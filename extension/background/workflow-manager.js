// Not Simple MCP v2.2 — Download Tracker, Span Waterfall Tracer (JSONL) & Human Workflow Recorder / Scheduler

const TRACKED_DOWNLOAD_WINDOW_MS = 2 * 60 * 1000;
const MAX_TRACE_SPANS = 2000;
const WORKFLOW_ALARM_PREFIX = 'nsm-wf-sched:';

// ==================== 1. AUTOMATIC DOWNLOAD TRACKER ====================

export class DownloadTracker {
  constructor() {
    /** @type {Map<string, { id: number, tabId: number | null, filename: string, ext: string, mime: string, url: string, referrer: string, state: string, bytesReceived: number, totalBytes: number, startedAt: number, updatedAt: number }>} */
    this.items = new Map();
    /** @type {Map<number, number>} */
    this.recentActiveTabs = new Map();
    this.bound = false;
  }

  init() {
    if (this.bound || typeof chrome === 'undefined' || !chrome.downloads) return;
    this.bound = true;

    chrome.downloads.onCreated?.addListener((dl) => {
      const tabId = this.inferTabId(dl);
      const rawName = dl.filename ? String(dl.filename).split(/[\\/]/).pop() || '' : '';
      const urlPath = (() => {
        try {
          return new URL(dl.finalUrl || dl.url || '').pathname.split('/').pop() || '';
        } catch {
          return '';
        }
      })();
      const displayName = rawName || urlPath || `download_${dl.id}`;
      const extMatch = displayName.match(/\.([a-z0-9]{1,10})$/i);
      this.items.set(String(dl.id), {
        id: dl.id,
        tabId,
        filename: displayName,
        fullPath: dl.filename || '',
        ext: extMatch ? extMatch[1].toLowerCase() : '',
        mime: dl.mime || '',
        url: dl.finalUrl || dl.url || '',
        referrer: dl.referrer || '',
        state: dl.state || 'in_progress',
        bytesReceived: dl.bytesReceived || 0,
        totalBytes: dl.totalBytes || 0,
        startedAt: Date.now(),
        updatedAt: Date.now(),
      });
      this.prune();
    });

    chrome.downloads.onChanged?.addListener((delta) => {
      const rec = this.items.get(String(delta.id));
      if (!rec) return;
      if (delta.filename?.current) {
        rec.fullPath = delta.filename.current;
        rec.filename = String(delta.filename.current).split(/[\\/]/).pop() || rec.filename;
        const extMatch = rec.filename.match(/\.([a-z0-9]{1,10})$/i);
        if (extMatch) rec.ext = extMatch[1].toLowerCase();
      }
      if (delta.state?.current) rec.state = delta.state.current;
      if (delta.mime?.current) rec.mime = delta.mime.current;
      if (delta.bytesReceived?.current !== undefined) rec.bytesReceived = delta.bytesReceived.current;
      if (delta.totalBytes?.current !== undefined) rec.totalBytes = delta.totalBytes.current;
      rec.updatedAt = Date.now();
    });
  }

  noteTabAction(tabId) {
    if (typeof tabId === 'number') {
      this.recentActiveTabs.set(tabId, Date.now());
    }
  }

  inferTabId(dl) {
    if (typeof dl.tabId === 'number' && dl.tabId >= 0) return dl.tabId;
    let bestTabId = null;
    let bestTs = 0;
    const now = Date.now();
    for (const [tid, ts] of this.recentActiveTabs.entries()) {
      if (now - ts < 15000 && ts > bestTs) {
        bestTs = ts;
        bestTabId = tid;
      }
    }
    return bestTabId;
  }

  prune() {
    const cutoff = Date.now() - TRACKED_DOWNLOAD_WINDOW_MS;
    for (const [k, v] of this.items.entries()) {
      if (v.updatedAt < cutoff) this.items.delete(k);
    }
  }

  getRecentForTab(tabId, sinceTs = 0) {
    this.prune();
    const minTs = sinceTs > 0 ? sinceTs - 500 : Date.now() - TRACKED_DOWNLOAD_WINDOW_MS;
    const out = [];
    for (const v of this.items.values()) {
      if ((v.tabId === tabId || v.tabId === null) && v.updatedAt >= minTs) {
        out.push({
          id: v.id,
          filename: v.filename,
          fullPath: v.fullPath || undefined,
          ext: v.ext || undefined,
          mime: v.mime || undefined,
          state: v.state,
          bytesReceived: v.bytesReceived,
          totalBytes: v.totalBytes > 0 ? v.totalBytes : undefined,
        });
      }
    }
    return out.slice(-5);
  }
}

// ==================== 2. JSONL WATERFALL TRACE MANAGER ====================

export class SessionTraceManager {
  constructor() {
    /** @type {Array<object>} */
    this.spans = [];
    this.spanCounter = 0;
    this.showTracePill = false;
  }

  recordSpan(span) {
    const entry = {
      spanId: `sp_${++this.spanCounter}_${Date.now().toString(36)}`,
      traceId: `tr_${span.sessionId || 'default'}`,
      sessionId: span.sessionId || 'default',
      agentName: span.agentName || span.sessionId || 'Agent',
      tool: span.tool || '',
      action: span.action || undefined,
      tabId: span.tabId ?? null,
      url: span.url || '',
      startTs: span.startTs,
      endTs: span.endTs,
      durationMs: Math.max(0, (span.endTs || Date.now()) - (span.startTs || Date.now())),
      status: span.status || 'ok',
      error: span.error || undefined,
    };
    this.spans.push(entry);
    if (this.spans.length > MAX_TRACE_SPANS) {
      this.spans.splice(0, this.spans.length - MAX_TRACE_SPANS);
    }
    if (this.showTracePill && typeof entry.tabId === 'number' && typeof chrome !== 'undefined') {
      chrome.tabs
        ?.sendMessage(entry.tabId, {
          type: 'UPDATE_TRACE_PILL',
          visible: true,
          spanCount: this.getSpans({ sessionId: entry.sessionId }).length,
          lastTool: entry.tool,
          lastDurationMs: entry.durationMs,
        })
        .catch(() => {});
    }
    return entry;
  }

  getSpans({ sessionId, limit = 500 } = {}) {
    let list = this.spans;
    if (sessionId) list = list.filter((s) => s.sessionId === sessionId);
    return list.slice(-Math.min(MAX_TRACE_SPANS, Math.max(1, Number(limit || 500))));
  }

  exportJsonl({ sessionId, limit = 1000 } = {}) {
    const list = this.getSpans({ sessionId, limit });
    const jsonl = list.map((s) => JSON.stringify(s)).join('\n');
    const totalDurationMs = list.reduce((acc, s) => acc + (s.durationMs || 0), 0);
    const errorCount = list.filter((s) => s.status !== 'ok').length;
    return {
      spanCount: list.length,
      errorCount,
      totalToolTimeMs: totalDurationMs,
      jsonl,
      spans: list.slice(-50),
    };
  }

  clear(sessionId) {
    if (!sessionId) {
      const removed = this.spans.length;
      this.spans = [];
      return { cleared: removed };
    }
    const before = this.spans.length;
    this.spans = this.spans.filter((s) => s.sessionId !== sessionId);
    return { cleared: before - this.spans.length };
  }
}

// ==================== 3. HUMAN WORKFLOW RECORDER & ALARM SCHEDULER ====================

export class WorkflowManager {
  constructor({ tabGroupManager, getToolExecutor } = {}) {
    this.tabGroupManager = tabGroupManager || null;
    this.getToolExecutor = getToolExecutor || (() => null);
    /** @type {Map<number, { id: string, name: string, tabId: number, paused: boolean, skipSensitiveInputs: boolean, startedAt: number, steps: Array<object> }>} */
    this.activeRecordings = new Map();
    /** @type {Map<string, object>} */
    this.workflows = new Map();
    /** @type {Map<string, object>} */
    this.schedules = new Map();
    this.loaded = false;
    this.initPromise = null;
  }

  async init() {
    if (this.loaded) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      try {
        const data = await chrome.storage?.local?.get(['nsmWorkflows', 'nsmWorkflowSchedules']);
        if (Array.isArray(data?.nsmWorkflows)) {
          for (const wf of data.nsmWorkflows) {
            if (wf && wf.id) this.workflows.set(wf.id, wf);
          }
        }
        if (Array.isArray(data?.nsmWorkflowSchedules)) {
          for (const sc of data.nsmWorkflowSchedules) {
            if (sc && sc.id) this.schedules.set(sc.id, sc);
          }
        }
      } catch {}
      this.loaded = true;
    })();
    try {
      await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  async persist() {
    try {
      await chrome.storage?.local?.set({
        nsmWorkflows: Array.from(this.workflows.values()),
        nsmWorkflowSchedules: Array.from(this.schedules.values()),
      });
    } catch {}
  }

  async startRecording(tabId, { name = '', skipSensitiveInputs = true } = {}) {
    await this.init();
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) throw new Error(`Tab ${tabId} not found`);
    if (!tab.url || /^(?:chrome|chrome-extension|edge|about):/i.test(tab.url)) {
      throw new Error(`Cannot record workflow on protected page: ${tab.url || 'about:blank'}`);
    }

    const id = `wf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const wfName = String(name || tab.title || 'Recorded Workflow').trim().slice(0, 80);
    const rec = {
      id,
      name: wfName,
      tabId,
      startUrl: tab.url,
      paused: false,
      skipSensitiveInputs: skipSensitiveInputs !== false,
      startedAt: Date.now(),
      steps: [{ type: 'navigate', url: tab.url, ts: Date.now(), description: `Open ${tab.url}` }],
    };
    this.activeRecordings.set(tabId, rec);
    await this.injectRecorderListeners(tabId, rec.skipSensitiveInputs);
    return { status: 'recording', workflowId: id, name: wfName, tabId, startUrl: tab.url };
  }

  async injectRecorderListeners(tabId, skipSensitive = true) {
    if (typeof chrome === 'undefined' || !chrome.scripting?.executeScript) return;
    await chrome.scripting
      .executeScript({
        target: { tabId },
        func: (skipSens) => {
          if (window.__nsmWorkflowRecorderActive) {
            window.__nsmWorkflowRecorderSkipSensitive = skipSens;
            return;
          }
          window.__nsmWorkflowRecorderActive = true;
          window.__nsmWorkflowRecorderSkipSensitive = skipSens;

          const SENS_RE =
            /(?:pass(?:word|wd|phrase)?|secret|token|api[_-]?key|cvv|cvc|cc[_-]?num|card[_-]?num|otp|one[_-]?time|pin)/i;

          function isSensitive(el) {
            if (!el || !el.tagName) return false;
            const type = (el.getAttribute('type') || '').toLowerCase();
            if (type === 'password') return true;
            const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
            if (ac.includes('password') || ac.startsWith('cc-') || ac === 'one-time-code') return true;
            const attrs = `${el.name || ''} ${el.id || ''} ${el.getAttribute('aria-label') || ''}`;
            return SENS_RE.test(attrs);
          }

          function buildSelector(el) {
            if (!el || !el.tagName) return '';
            if (el.id && !/^\d/.test(el.id)) {
              return `#${CSS.escape(el.id)}`;
            }
            for (const attr of ['data-testid', 'data-test-id', 'data-qa', 'data-cy', 'name', 'aria-label']) {
              const v = el.getAttribute(attr);
              if (v && v.length < 80) {
                return `${el.tagName.toLowerCase()}[${attr}="${v.replace(/"/g, '\\"')}"]`;
              }
            }
            const parts = [];
            let cur = el;
            let depth = 0;
            while (cur && cur.nodeType === 1 && depth < 4 && cur !== document.body) {
              let seg = cur.tagName.toLowerCase();
              if (cur.id && !/^\d/.test(cur.id)) {
                parts.unshift(`#${CSS.escape(cur.id)}`);
                break;
              }
              const parent = cur.parentElement;
              if (parent) {
                const sameTag = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
                if (sameTag.length > 1) {
                  seg += `:nth-of-type(${sameTag.indexOf(cur) + 1})`;
                }
              }
              parts.unshift(seg);
              cur = parent;
              depth++;
            }
            return parts.join(' > ');
          }

          function getElementLabel(el) {
            return (
              el.getAttribute?.('aria-label') ||
              el.getAttribute?.('placeholder') ||
              el.innerText ||
              el.value ||
              el.getAttribute?.('name') ||
              el.id ||
              el.tagName?.toLowerCase() ||
              ''
            )
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 80);
          }

          const onClick = (e) => {
            if (!window.__nsmWorkflowRecorderActive || !e.isTrusted) return;
            const target = e.target?.closest?.('button, a, input, select, textarea, [role="button"], [onclick]') || e.target;
            if (!target || target.id?.startsWith('nsm-')) return;
            const rect = target.getBoundingClientRect();
            chrome.runtime
              .sendMessage({
                type: 'WORKFLOW_RECORDER_STEP',
                step: {
                  type: 'click',
                  selector: buildSelector(target),
                  label: getElementLabel(target),
                  tag: target.tagName?.toLowerCase() || '',
                  coordinate: [Math.round(rect.left + rect.width / 2), Math.round(rect.top + rect.height / 2)],
                  url: location.href,
                  ts: Date.now(),
                },
              })
              .catch(() => {});
          };

          const onChange = (e) => {
            if (!window.__nsmWorkflowRecorderActive || !e.isTrusted) return;
            const target = e.target;
            if (!target || !target.tagName) return;
            const sens = isSensitive(target);
            if (sens && window.__nsmWorkflowRecorderSkipSensitive) return;
            const val =
              target.type === 'checkbox' || target.type === 'radio'
                ? Boolean(target.checked)
                : sens
                  ? '[REDACTED]'
                  : String(target.value ?? '');
            chrome.runtime
              .sendMessage({
                type: 'WORKFLOW_RECORDER_STEP',
                step: {
                  type: 'input',
                  selector: buildSelector(target),
                  label: getElementLabel(target),
                  value: val,
                  url: location.href,
                  ts: Date.now(),
                },
              })
              .catch(() => {});
          };

          const onKeyDown = (e) => {
            if (!window.__nsmWorkflowRecorderActive || !e.isTrusted) return;
            if (e.key === 'Enter' || e.key === 'Escape') {
              chrome.runtime
                .sendMessage({
                  type: 'WORKFLOW_RECORDER_STEP',
                  step: {
                    type: 'key',
                    key: e.key,
                    url: location.href,
                    ts: Date.now(),
                  },
                })
                .catch(() => {});
            }
          };

          document.addEventListener('click', onClick, true);
          document.addEventListener('change', onChange, true);
          document.addEventListener('keydown', onKeyDown, true);

          window.__nsmTeardownWorkflowRecorder = () => {
            window.__nsmWorkflowRecorderActive = false;
            document.removeEventListener('click', onClick, true);
            document.removeEventListener('change', onChange, true);
            document.removeEventListener('keydown', onKeyDown, true);
          };
        },
        args: [Boolean(skipSensitive)],
      })
      .catch(() => {});
  }

  recordIncomingStep(tabId, step) {
    const rec = this.activeRecordings.get(tabId);
    if (!rec || rec.paused || !step) return false;
    const prev = rec.steps[rec.steps.length - 1];
    // Deduplicate rapid identical inputs on the same selector
    if (
      prev &&
      prev.type === 'input' &&
      step.type === 'input' &&
      prev.selector &&
      prev.selector === step.selector
    ) {
      prev.value = step.value;
      prev.ts = step.ts;
      prev.description = `Fill "${step.label || step.selector}" with "${String(step.value).slice(0, 30)}"`;
      return true;
    }
    const desc =
      step.type === 'click'
        ? `Click "${step.label || step.selector}"`
        : step.type === 'input'
          ? `Fill "${step.label || step.selector}" with "${String(step.value).slice(0, 30)}"`
          : step.type === 'key'
            ? `Press ${step.key}`
            : `Navigate to ${step.url}`;
    rec.steps.push({ ...step, description: desc });
    return true;
  }

  onTabNavigated(tabId, url) {
    const rec = this.activeRecordings.get(tabId);
    if (!rec || rec.paused || !url) return;
    this.injectRecorderListeners(tabId, rec.skipSensitiveInputs).catch(() => {});
    const last = rec.steps[rec.steps.length - 1];
    if (!last || last.url !== url) {
      rec.steps.push({ type: 'navigate', url, ts: Date.now(), description: `Navigate to ${url}` });
    }
  }

  pauseRecording(tabId, paused = true) {
    const rec = this.activeRecordings.get(tabId);
    if (!rec) throw new Error(`No active workflow recording on tab ${tabId}`);
    rec.paused = Boolean(paused);
    return { status: rec.paused ? 'paused' : 'recording', tabId, stepCount: rec.steps.length };
  }

  async stopRecording(tabId, { save = true, name } = {}) {
    await this.init();
    const rec = this.activeRecordings.get(tabId);
    if (!rec) throw new Error(`No active workflow recording on tab ${tabId}`);
    this.activeRecordings.delete(tabId);

    if (typeof chrome !== 'undefined' && chrome.scripting?.executeScript) {
      await chrome.scripting
        .executeScript({
          target: { tabId },
          func: () => window.__nsmTeardownWorkflowRecorder?.(),
        })
        .catch(() => {});
    }

    const wf = {
      id: rec.id,
      name: String(name || rec.name).trim().slice(0, 80),
      startUrl: rec.startUrl,
      createdAt: rec.startedAt,
      updatedAt: Date.now(),
      stepCount: rec.steps.length,
      steps: rec.steps,
    };

    if (save !== false) {
      this.workflows.set(wf.id, wf);
      await this.persist();
    }
    return { status: 'stopped', saved: save !== false, workflow: wf };
  }

  getActiveRecordings() {
    return Array.from(this.activeRecordings.values()).map((r) => ({
      workflowId: r.id,
      name: r.name,
      tabId: r.tabId,
      paused: r.paused,
      stepCount: r.steps.length,
      startedAt: r.startedAt,
    }));
  }

  findWorkflow(idOrName) {
    if (!idOrName) return null;
    if (this.workflows.has(idOrName)) return this.workflows.get(idOrName);
    const low = String(idOrName).toLowerCase().trim();
    for (const wf of this.workflows.values()) {
      if (String(wf.name || '').toLowerCase() === low || wf.id.toLowerCase() === low) return wf;
    }
    return null;
  }

  async saveCustomWorkflow(payload = {}) {
    await this.init();
    const id = payload.id || `wf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const steps = Array.isArray(payload.steps) ? payload.steps : [];
    const wf = {
      id,
      name: String(payload.name || id).trim().slice(0, 80),
      startUrl: payload.startUrl || steps.find((s) => s.url)?.url || '',
      createdAt: payload.createdAt || Date.now(),
      updatedAt: Date.now(),
      stepCount: steps.length,
      steps,
    };
    this.workflows.set(id, wf);
    await this.persist();
    return wf;
  }

  async deleteWorkflow(idOrName) {
    await this.init();
    const wf = this.findWorkflow(idOrName);
    if (!wf) throw new Error(`Workflow '${idOrName}' not found`);
    this.workflows.delete(wf.id);
    for (const [sid, sc] of Array.from(this.schedules.entries())) {
      if (sc.workflowId === wf.id) {
        await this.unscheduleWorkflow(sid);
      }
    }
    await this.persist();
    return { deleted: wf.id, name: wf.name };
  }

  toPlaywrightSpec(wf, { testName = '', framework = 'playwright' } = {}) {
    const title = String(testName || wf.name || 'Recorded flow').replace(/'/g, "\\'");
    const importLine =
      framework === 'vitest'
        ? `import { test, expect } from 'vitest';`
        : `import { test, expect } from '@playwright/test';`;

    const buildLocatorCode = (s) => {
      const sel = String(s.selector || '');
      const tid = sel.match(/\[data-(?:testid|test-id|qa|cy)="([^"]+)"\]/i);
      if (tid) {
        return `page.getByTestId(${JSON.stringify(tid[1])})`;
      }
      const aria = sel.match(/\[aria-label="([^"]+)"\]/i);
      if (aria) {
        const role = s.tag === 'a' ? 'link' : s.tag === 'input' ? 'textbox' : 'button';
        return `page.getByRole(${JSON.stringify(role)}, { name: ${JSON.stringify(aria[1])} })`;
      }
      if (s.type === 'click' && s.label && ['button', 'a'].includes(s.tag || '')) {
        const role = s.tag === 'a' ? 'link' : 'button';
        return `page.getByRole(${JSON.stringify(role)}, { name: ${JSON.stringify(s.label)} })`;
      }
      if (s.type === 'input' && s.label && (!sel || !sel.startsWith('#'))) {
        return `page.getByLabel(${JSON.stringify(s.label)}).or(page.getByPlaceholder(${JSON.stringify(s.label)})).first()`;
      }
      if (sel) {
        return `page.locator(${JSON.stringify(sel)})`;
      }
      if (s.label) {
        return `page.getByText(${JSON.stringify(s.label)}).first()`;
      }
      return null;
    };

    const lines = [
      importLine,
      '',
      `test('${title}', async ({ page }) => {`,
    ];

    const steps = wf.steps || [];
    if (wf.startUrl && (!steps[0] || steps[0].type !== 'navigate')) {
      lines.push(`  await page.goto(${JSON.stringify(wf.startUrl)});`);
    }

    for (const s of steps) {
      if (s.type === 'navigate' && s.url) {
        lines.push(`  await page.goto(${JSON.stringify(s.url)});`);
      } else if (s.type === 'click') {
        const loc = buildLocatorCode(s);
        if (loc) {
          lines.push(`  await ${loc}.click();`);
        } else if (Array.isArray(s.coordinate)) {
          lines.push(`  await page.mouse.click(${s.coordinate[0]}, ${s.coordinate[1]});`);
        }
      } else if (s.type === 'input') {
        const loc = buildLocatorCode(s);
        if (loc) {
          if (typeof s.value === 'boolean') {
            lines.push(`  await ${loc}.${s.value ? 'check' : 'uncheck'}();`);
          } else {
            lines.push(`  await ${loc}.fill(${JSON.stringify(String(s.value ?? ''))});`);
          }
        }
      } else if (s.type === 'key' && s.key) {
        lines.push(`  await page.keyboard.press(${JSON.stringify(s.key)});`);
      }
    }

    const lastNav = [...(wf.steps || [])].reverse().find((s) => s.url);
    if (lastNav?.url) {
      try {
        const parsed = new URL(lastNav.url);
        lines.push(`  await expect(page).toHaveURL(new RegExp(${JSON.stringify(parsed.pathname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))}));`);
      } catch {}
    }

    lines.push('});', '');
    return lines.join('\n');
  }

  toBrowserBatchSteps(wf) {
    return (wf.steps || []).map((s) => {
      if (s.type === 'navigate') {
        return { tool: 'navigate', arguments: { url: s.url } };
      }
      if (s.type === 'input') {
        if (s.label) {
          return { tool: 'smart_act', arguments: { instruction: `fill ${s.label}`, value: s.value } };
        }
        return {
          tool: 'javascript_tool',
          arguments: {
            text: `(() => { const el = document.querySelector(${JSON.stringify(s.selector)}); if (el) { el.value = ${JSON.stringify(s.value)}; el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); return true; } return false; })()`,
          },
        };
      }
      if (s.type === 'key') {
        return { tool: 'computer', arguments: { action: 'key', text: s.key } };
      }
      if (s.label) {
        return { tool: 'smart_act', arguments: { instruction: `click ${s.label}` } };
      }
      return { tool: 'computer', arguments: { action: 'left_click', coordinate: s.coordinate || [100, 100] } };
    });
  }

  async runWorkflow(sessionId, idOrName, { tabId = null, startUrl = '', variables = {} } = {}) {
    await this.init();
    const wf = this.findWorkflow(idOrName);
    if (!wf) throw new Error(`Workflow '${idOrName}' not found`);
    const executor = this.getToolExecutor();
    if (!executor) throw new Error('Tool executor unavailable');

    let targetTabId = typeof tabId === 'number' ? tabId : null;
    if (!targetTabId) {
      const created = await executor.executeTool(sessionId, 'tabs_create_mcp', {
        url: startUrl || wf.startUrl || 'about:blank',
        displayName: `Flow: ${wf.name.slice(0, 18)}`,
      });
      targetTabId = created.createdTabId || created.tabs?.[0]?.tabId;
    }

    const applyVars = (val) => {
      if (typeof val !== 'string') return val;
      return val.replace(/\{\{(\w+)\}\}/g, (_, k) => (variables[k] !== undefined ? String(variables[k]) : `{{${k}}}`));
    };

    const stepResults = [];
    for (let i = 0; i < wf.steps.length; i++) {
      const s = wf.steps[i];
      if (i === 0 && s.type === 'navigate' && !tabId && (startUrl || wf.startUrl)) {
        stepResults.push({ step: 1, type: 'navigate', status: 'ok', url: startUrl || wf.startUrl });
        continue;
      }
      try {
        if (s.type === 'navigate') {
          await executor.executeTool(sessionId, 'navigate', { tabId: targetTabId, url: applyVars(s.url) });
        } else if (s.type === 'key') {
          await executor.executeTool(sessionId, 'computer', { tabId: targetTabId, action: 'key', text: s.key });
        } else if (s.type === 'click') {
          const clickedViaSelector = s.selector
            ? await chrome.scripting
                .executeScript({
                  target: { tabId: targetTabId },
                  world: 'MAIN',
                  args: [s.selector],
                  func: (sel) => {
                    const el = document.querySelector(sel);
                    if (!el) return false;
                    el.scrollIntoView({ block: 'center', behavior: 'instant' });
                    el.click();
                    return true;
                  },
                })
                .then((r) => Boolean(r?.[0]?.result))
                .catch(() => false)
            : false;
          if (!clickedViaSelector) {
            if (s.label) {
              await executor.executeTool(sessionId, 'smart_act', {
                tabId: targetTabId,
                instruction: `click ${s.label}`,
              });
            } else if (Array.isArray(s.coordinate)) {
              await executor.executeTool(sessionId, 'computer', {
                tabId: targetTabId,
                action: 'left_click',
                coordinate: s.coordinate,
              });
            }
          }
        } else if (s.type === 'input') {
          const val = applyVars(s.value);
          const filledViaSelector = s.selector
            ? await chrome.scripting
                .executeScript({
                  target: { tabId: targetTabId },
                  world: 'MAIN',
                  args: [s.selector, val],
                  func: (sel, v) => {
                    const el = document.querySelector(sel);
                    if (!el) return false;
                    el.focus();
                    if (el.type === 'checkbox' || el.type === 'radio') {
                      el.checked = Boolean(v);
                    } else {
                      const proto =
                        el.tagName.toLowerCase() === 'textarea'
                          ? window.HTMLTextAreaElement.prototype
                          : window.HTMLInputElement.prototype;
                      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
                      if (setter) setter.call(el, String(v));
                      else el.value = String(v);
                    }
                    el.dispatchEvent(new Event('input', { bubbles: true }));
                    el.dispatchEvent(new Event('change', { bubbles: true }));
                    return true;
                  },
                })
                .then((r) => Boolean(r?.[0]?.result))
                .catch(() => false)
            : false;
          if (!filledViaSelector && s.label) {
            await executor.executeTool(sessionId, 'smart_act', {
              tabId: targetTabId,
              instruction: `fill ${s.label}`,
              value: val,
            });
          }
        }
        await executor.waitForTabLoad?.(targetTabId, 4000);
        stepResults.push({ step: i + 1, type: s.type, description: s.description, status: 'ok' });
      } catch (err) {
        stepResults.push({
          step: i + 1,
          type: s.type,
          description: s.description,
          status: 'error',
          error: err?.message || String(err),
        });
        break;
      }
    }

    return {
      workflowId: wf.id,
      name: wf.name,
      tabId: targetTabId,
      executedSteps: stepResults.length,
      totalSteps: wf.steps.length,
      results: stepResults,
    };
  }

  async scheduleWorkflow({ workflowId, intervalMinutes = 60, dailyAt = '', startUrl = '', lifecycle = 'ephemeral' } = {}) {
    await this.init();
    const wf = this.findWorkflow(workflowId);
    if (!wf) throw new Error(`Workflow '${workflowId}' not found`);

    const scheduleId = `sched_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const alarmName = `${WORKFLOW_ALARM_PREFIX}${scheduleId}`;

    let when;
    let periodInMinutes = Math.max(1, Number(intervalMinutes || 60));
    if (dailyAt && /^\d{1,2}:\d{2}$/.test(dailyAt.trim())) {
      const [hh, mm] = dailyAt.trim().split(':').map(Number);
      const next = new Date();
      next.setHours(hh, mm, 0, 0);
      if (next.getTime() <= Date.now()) next.setDate(next.getDate() + 1);
      when = next.getTime();
      periodInMinutes = 24 * 60;
    }

    const sched = {
      id: scheduleId,
      alarmName,
      workflowId: wf.id,
      workflowName: wf.name,
      intervalMinutes: periodInMinutes,
      dailyAt: dailyAt || undefined,
      startUrl: startUrl || wf.startUrl,
      lifecycle,
      createdAt: Date.now(),
      lastRunAt: null,
      lastStatus: null,
    };
    this.schedules.set(scheduleId, sched);
    await this.persist();

    if (typeof chrome !== 'undefined' && chrome.alarms?.create) {
      await chrome.alarms.create(alarmName, when ? { when, periodInMinutes } : { delayInMinutes: periodInMinutes, periodInMinutes });
    }
    return sched;
  }

  async unscheduleWorkflow(scheduleId) {
    await this.init();
    const sc = this.schedules.get(scheduleId);
    if (!sc) throw new Error(`Schedule '${scheduleId}' not found`);
    this.schedules.delete(scheduleId);
    if (typeof chrome !== 'undefined' && chrome.alarms?.clear) {
      await chrome.alarms.clear(sc.alarmName);
    }
    await this.persist();
    return { unscheduled: scheduleId };
  }

  async handleAlarm(alarm) {
    if (!alarm?.name?.startsWith(WORKFLOW_ALARM_PREFIX)) return false;
    await this.init();
    const scheduleId = alarm.name.slice(WORKFLOW_ALARM_PREFIX.length);
    const sc = this.schedules.get(scheduleId);
    if (!sc) return false;
    const sessionId = `sched_${scheduleId}_${Date.now().toString(36)}`;
    try {
      const executor = this.getToolExecutor();
      if (executor && sc.lifecycle === 'ephemeral') {
        await executor.executeTool(sessionId, 'tabs_context_mcp', {
          displayName: `⏰ ${sc.workflowName.slice(0, 16)}`,
          lifecycle: 'ephemeral',
        });
      }
      await this.runWorkflow(sessionId, sc.workflowId, { startUrl: sc.startUrl });
      sc.lastRunAt = Date.now();
      sc.lastStatus = 'ok';
      if (sc.lifecycle === 'ephemeral' && this.tabGroupManager) {
        await this.tabGroupManager.closeSessionGroup(sessionId).catch(() => {});
      }
    } catch (err) {
      sc.lastRunAt = Date.now();
      sc.lastStatus = `error: ${err?.message || String(err)}`;
    }
    await this.persist();
    return true;
  }
}
