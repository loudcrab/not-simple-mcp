import type { CdpSession } from './session.ts';

interface Trace {
  startedAt: number;
  categories: string[];
  eventCount: number;
  categoryCounts: Record<string, number>;
  slowEventCount: number;
  slowEvents: { name: string; cat: string; durMs: number }[];
  completeWaiter?: (() => void) | null;
}

export class Tracing {
  private readonly session: CdpSession;
  private readonly traces = new Map<number, Trace>();

  constructor(session: CdpSession) {
    this.session = session;
    // Tracing events may come without a tab: they then belong to every running trace.
    session.onEvent((method, params, sourceTabId) => {
      if (method === 'Tracing.dataCollected') this.collect(params.value, sourceTabId);
      else if (method === 'Tracing.tracingComplete') this.complete(sourceTabId);
    });
    session.held.register('performance trace', this.traces);
  }

  private collect(value: unknown, sourceTabId: number | undefined) {
    const items: { name: string; cat: string; dur?: number }[] = Array.isArray(value) ? value : [];
    for (const [tabId, tr] of this.traces.entries()) {
      if (typeof sourceTabId === 'number' && sourceTabId !== tabId) continue;
      tr.eventCount += items.length;
      for (const ev of items) {
        const cat = ev.cat || 'other';
        tr.categoryCounts[cat] = (tr.categoryCounts[cat] || 0) + 1;
        if (ev.dur && ev.dur > 5000) {
          tr.slowEventCount++;
          tr.slowEvents.push({ name: ev.name, cat: ev.cat, durMs: Number((ev.dur / 1000).toFixed(2)) });
        }
      }
      tr.slowEvents = tr.slowEvents.sort((a, b) => b.durMs - a.durMs).slice(0, 25);
    }
  }

  private complete(sourceTabId: number | undefined) {
    for (const [tabId, tr] of this.traces.entries()) {
      if (typeof sourceTabId === 'number' && sourceTabId !== tabId) continue;
      const waiter = tr.completeWaiter;
      tr.completeWaiter = null;
      waiter?.();
    }
  }

  async startTrace(tabId: number, categories?: string[]) {
    await this.session.ensureAttached(tabId);
    const cats =
      Array.isArray(categories) && categories.length > 0
        ? categories
        : ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'blink.user_timing', 'v8.execute'];
    await this.session.sendCommand(tabId, 'Tracing.start', {
      categories: cats.join(','),
      transferMode: 'ReportEvents',
    });
    // Only now: Chrome refuses a second start, and what the first one has collected has to stay.
    this.traces.set(tabId, {
      startedAt: Date.now(),
      categories: cats,
      eventCount: 0,
      categoryCounts: {},
      slowEventCount: 0,
      slowEvents: [],
    });
    return { status: 'trace_started', tabId, categories: cats };
  }

  async stopTrace(tabId: number) {
    const tr = this.traces.get(tabId);
    if (!tr) {
      return { status: 'no_active_trace', tabId };
    }
    const waiter = new Promise<void>((resolve) => {
      tr.completeWaiter = resolve;
      setTimeout(resolve, 4000);
    });
    await this.session.sendCommand(tabId, 'Tracing.end', {});
    await waiter;
    this.traces.delete(tabId);
    return {
      status: 'trace_stopped',
      tabId,
      durationMs: Date.now() - tr.startedAt,
      eventCount: tr.eventCount,
      categoryCounts: tr.categoryCounts,
      slowEventCount: tr.slowEventCount,
      slowEvents: tr.slowEvents,
    };
  }

  async getPerformanceMetrics(tabId: number): Promise<Record<string, number>> {
    await this.session.ensureAttached(tabId);
    const res = await this.session.sendCommand<{ metrics?: { name: string; value: number }[] }>(tabId, 'Performance.getMetrics', {});
    const map: Record<string, number> = {};
    for (const m of res?.metrics || []) {
      map[m.name] = m.value;
    }
    return map;
  }
}
