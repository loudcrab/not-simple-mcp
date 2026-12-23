import type { ToolArgs } from '../../../protocol/tools/index.ts';
import type { CdpSession } from './session.ts';
import type { Tracing } from './tracing.ts';
import { LONG_TIMEOUT_MS } from '../running-call.ts';

interface HeapSnapshot {
  snapshot?: {
    meta?: { node_fields: string[]; node_types: string[][]; edge_fields: string[]; edge_types: string[][] };
  };
  nodes?: number[];
  edges?: number[];
  strings?: string[];
}

interface MemorySnapshot {
  usedHeapMB: number;
  totalHeapMB: number;
  documents: number;
  nodes: number;
  jsEventListeners: number;
  ts: number;
}

interface RemoteResult<T = unknown> {
  exceptionDetails?: unknown;
  result?: { objectId?: string; value?: T };
}

/** Memory counters, live instances and heap snapshots. */
export class Heap {
  private readonly session: CdpSession;
  private readonly tracing: Tracing;
  private readonly lastMemorySnapshots = new Map<number, MemorySnapshot>();
  private readonly heapChunks = new Map<number, { byteLength: number; chunkCount: number; chunks: string[] }>();

  constructor(session: CdpSession, tracing: Tracing) {
    this.session = session;
    this.tracing = tracing;
    session.onTabEvent((tabId, method, params) => {
      if (method === 'HeapProfiler.addHeapSnapshotChunk' && params.chunk) this.addChunk(tabId, params.chunk as string);
    });
    session.onTabClosed((tabId) => {
      this.lastMemorySnapshots.delete(tabId);
      this.heapChunks.delete(tabId);
    });
  }

  private addChunk(tabId: number, chunk: string) {
    const hc = this.heapChunks.get(tabId);
    if (!hc) return;
    hc.chunkCount++;
    hc.byteLength += chunk.length;
    if (hc.byteLength <= 120 * 1024 * 1024) hc.chunks.push(chunk);
  }

  async getMemoryDiagnostics(tabId: number, args: Partial<ToolArgs<'memory_diagnostics'>> = {}) {
    const action = args.action || 'snapshot';
    await this.session.ensureAttached(tabId);

    if (action === 'count_instances') {
      return this.countLiveInstances(
        tabId,
        args.className || args.constructorName || args.prototypeExpression || ''
      );
    }
    if (action === 'detached_dom' || action === 'heap_retainers') {
      return this.analyzeHeapSnapshot(tabId, {
        mode: action,
        targetFilter: args.targetFilter || args.className || args.constructorName || '',
        maxRetainers: Number(args.maxRetainers || 15),
      });
    }

    if (action === 'gc') {
      await this.session.sendCommand(tabId, 'HeapProfiler.collectGarbage', {});
    }
    const [domCounters, perfMetrics] = await Promise.all([
      this.session
        .sendCommand<Partial<Pick<MemorySnapshot, 'documents' | 'nodes' | 'jsEventListeners'>>>(
          tabId,
          'Memory.getDOMCounters',
          {}
        )
        .catch((): Partial<MemorySnapshot> => ({})),
      this.tracing.getPerformanceMetrics(tabId).catch((): Record<string, number> => ({})),
    ]);

    const current = {
      usedHeapMB: Number(((perfMetrics.JSHeapUsedSize || 0) / (1024 * 1024)).toFixed(2)),
      totalHeapMB: Number(((perfMetrics.JSHeapTotalSize || 0) / (1024 * 1024)).toFixed(2)),
      documents: domCounters.documents ?? perfMetrics.Documents ?? 0,
      nodes: domCounters.nodes ?? perfMetrics.Nodes ?? 0,
      jsEventListeners: domCounters.jsEventListeners ?? perfMetrics.JSEventListeners ?? 0,
      ts: Date.now(),
    };

    const prev = this.lastMemorySnapshots.get(tabId) || null;
    this.lastMemorySnapshots.set(tabId, current);

    const delta = prev
      ? {
          usedHeapMB: Number((current.usedHeapMB - prev.usedHeapMB).toFixed(2)),
          nodes: current.nodes - prev.nodes,
          jsEventListeners: current.jsEventListeners - prev.jsEventListeners,
          elapsedSec: Number(((current.ts - prev.ts) / 1000).toFixed(1)),
        }
      : null;

    return { tabId, action, current, delta };
  }

  async countLiveInstances(tabId: number, className = '') {
    const clean = String(className || '').trim();
    if (!clean) {
      throw new Error('className (e.g. "HTMLDivElement", "WebSocket", "Map") is required for count_instances');
    }
    if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(clean)) {
      throw new Error(
        `Invalid constructor/prototype identifier '${clean}'. Only dotted identifier paths (e.g. "WebSocket" or "window.MyStore") are allowed.`
      );
    }
    const segmentsJson = JSON.stringify(clean.split('.'));
    const objectGroup = `nsm_qo_${Date.now()}`;
    await this.session.sendCommand(tabId, 'HeapProfiler.collectGarbage', {}).catch(() => {});
    try {
      const protoEval = await this.session.sendCommand<RemoteResult>(tabId, 'Runtime.evaluate', {
        expression: `(() => {
          const parts = ${segmentsJson};
          let cur = globalThis;
          for (const part of parts) {
            if (cur == null) return null;
            cur = cur[part];
          }
          if (typeof cur === 'function' && cur.prototype) return cur.prototype;
          if (cur && typeof cur === 'object') return cur;
          return null;
        })()`,
        objectGroup,
        returnByValue: false,
      });

      if (protoEval?.exceptionDetails || !protoEval?.result?.objectId) {
        throw new Error(`Constructor or prototype '${clean}' not found in global scope`);
      }

      const queried = await this.session.sendCommand<{ objects: { objectId: string } }>(tabId, 'Runtime.queryObjects', {
        prototypeObjectId: protoEval.result.objectId,
        objectGroup,
      });

      const countEval = await this.session.sendCommand<RemoteResult<{ count: number; sampleKeys: string[] }>>(tabId, 'Runtime.callFunctionOn', {
        objectId: queried.objects.objectId,
        functionDeclaration: `function() {
          return {
            count: Array.isArray(this) ? this.length : 0,
            sampleKeys: Array.isArray(this) && this[0] && typeof this[0] === 'object'
              ? Object.keys(this[0]).slice(0, 15)
              : [],
          };
        }`,
        returnByValue: true,
      });

      return {
        tabId,
        action: 'count_instances',
        className: clean,
        liveInstances: countEval?.result?.value?.count ?? 0,
        sampleKeys: countEval?.result?.value?.sampleKeys || [],
      };
    } finally {
      await this.session.undo(tabId, 'Runtime.releaseObjectGroup', { objectGroup });
    }
  }

  async analyzeHeapSnapshot(tabId: number, { mode = 'heap_retainers', targetFilter = '', maxRetainers = 15 } = {}) {
    await this.session.ensureAttached(tabId);
    await this.session.sendCommand(tabId, 'HeapProfiler.enable', {}).catch(() => {});
    await this.session.sendCommand(tabId, 'HeapProfiler.collectGarbage', {}).catch(() => {});

    this.heapChunks.set(tabId, { byteLength: 0, chunkCount: 0, chunks: [] });
    try {
      await this.session.sendCommand(tabId, 'HeapProfiler.takeHeapSnapshot', {
        reportProgress: false,
        captureNumericValue: false,
      }, LONG_TIMEOUT_MS);
      const hc = this.heapChunks.get(tabId);
      if (!hc || hc.chunks.length === 0) {
        throw new Error('Empty V8 heap snapshot received');
      }
      const rawJson = hc.chunks.join('');
      const parsed = JSON.parse(rawJson);
      const analysis = parseV8HeapSnapshot(parsed, {
        targetFilter,
        maxRetainers: Math.min(40, Math.max(1, maxRetainers)),
      });
      return {
        tabId,
        action: mode,
        snapshotMB: Number((hc.byteLength / (1024 * 1024)).toFixed(2)),
        ...analysis,
      };
    } finally {
      this.heapChunks.delete(tabId);
      await this.session.undo(tabId, 'HeapProfiler.disable');
    }
  }
}

/**
 * Parses a V8 HeapProfiler JSON snapshot to locate Detached DOM nodes, top memory constructors,
 * and shortest BFS retaining paths from GC roots.
 */
export function parseV8HeapSnapshot(rawSnapshot: string | HeapSnapshot, { targetFilter = '', maxRetainers = 15 } = {}) {
  const snapshotJson: HeapSnapshot = typeof rawSnapshot === 'string' ? JSON.parse(rawSnapshot) : rawSnapshot;
  const meta = snapshotJson?.snapshot?.meta;
  const nodes = snapshotJson?.nodes;
  const edges = snapshotJson?.edges;
  const strings = snapshotJson?.strings;

  if (!meta || !Array.isArray(nodes) || !Array.isArray(edges) || !Array.isArray(strings)) {
    throw new Error('Malformed V8 heap snapshot format');
  }

  const nodeFields = meta.node_fields;
  const nodeStride = nodeFields.length;
  const nodeTypes = meta.node_types[0];
  const typeIdx = nodeFields.indexOf('type');
  const nameIdx = nodeFields.indexOf('name');
  const idIdx = nodeFields.indexOf('id');
  const selfSizeIdx = nodeFields.indexOf('self_size');
  const edgeCountIdx = nodeFields.indexOf('edge_count');

  const edgeFields = meta.edge_fields;
  const edgeStride = edgeFields.length;
  const edgeTypes = meta.edge_types[0];
  const eTypeIdx = edgeFields.indexOf('type');
  const eNameIdx = edgeFields.indexOf('name_or_index');
  const eToNodeIdx = edgeFields.indexOf('to_node');

  const nodeCount = Math.floor(nodes.length / nodeStride);
  const edgeStarts = new Int32Array(nodeCount + 1);
  let runningEdgeOffset = 0;

  const constructorStats = new Map<string, { name: string; count: number; selfSizeBytes: number }>();
  const detachedCandidates: { nodeOrdinal: number; id: string; type: string; name: string; selfSizeBytes: number }[] = [];
  const filterLower = String(targetFilter || '').trim().toLowerCase();

  for (let n = 0; n < nodeCount; n++) {
    edgeStarts[n] = runningEdgeOffset;
    const base = n * nodeStride;
    const eCount = nodes[base + edgeCountIdx];
    runningEdgeOffset += eCount * edgeStride;

    const nType = nodeTypes[nodes[base + typeIdx]] || '';
    const nName = strings[nodes[base + nameIdx]] || '';
    const selfSize = nodes[base + selfSizeIdx] || 0;

    if (nType === 'object' || nType === 'native') {
      const prev = constructorStats.get(nName) || { name: nName, count: 0, selfSizeBytes: 0 };
      prev.count++;
      prev.selfSizeBytes += selfSize;
      constructorStats.set(nName, prev);
    }

    const isDetached = nName.startsWith('Detached ') || /^Detached\b/i.test(nName);
    const matchesFilter = filterLower ? nName.toLowerCase().includes(filterLower) : isDetached;

    if (matchesFilter && n > 0) {
      detachedCandidates.push({
        nodeOrdinal: n,
        id: `@${nodes[base + idIdx]}`,
        type: nType,
        name: nName,
        selfSizeBytes: selfSize,
      });
    }
  }
  edgeStarts[nodeCount] = runningEdgeOffset;

  const targetOrdinals = new Set(
    detachedCandidates
      .sort((a, b) => b.selfSizeBytes - a.selfSizeBytes)
      .slice(0, maxRetainers)
      .map((c) => c.nodeOrdinal)
  );

  // BFS from GC Root (ordinal 0) to discover shortest strong retaining paths
  const parentNode = new Int32Array(nodeCount).fill(-1);
  const parentEdgeLabel = new Array<string>(nodeCount);
  const visited = new Uint8Array(nodeCount);
  const queue = new Int32Array(nodeCount);
  let head = 0;
  let tail = 0;

  if (nodeCount > 0 && targetOrdinals.size > 0) {
    visited[0] = 1;
    queue[tail++] = 0;
    let remainingTargets = targetOrdinals.size;

    while (head < tail && remainingTargets > 0) {
      const cur = queue[head++];
      const eStart = edgeStarts[cur];
      const eEnd = edgeStarts[cur + 1];

      for (let e = eStart; e < eEnd; e += edgeStride) {
        const edgeType = edgeTypes[edges[e + eTypeIdx]] || '';
        if (edgeType === 'weak' || edgeType === 'shortcut') continue;

        const toRaw = edges[e + eToNodeIdx];
        const toOrd = Math.floor(toRaw / nodeStride);
        if (toOrd <= 0 || toOrd >= nodeCount || visited[toOrd]) continue;

        visited[toOrd] = 1;
        parentNode[toOrd] = cur;
        const rawEdgeName = edges[e + eNameIdx];
        parentEdgeLabel[toOrd] =
          edgeType === 'element' || edgeType === 'hidden'
            ? `[${rawEdgeName}]`
            : `.${strings[rawEdgeName] || rawEdgeName}`;
        queue[tail++] = toOrd;

        if (targetOrdinals.has(toOrd)) {
          remainingTargets--;
        }
      }
    }
  }

  const buildPath = (ord: number) => {
    const chain: string[] = [];
    let cur = ord;
    let guard = 0;
    while (cur > 0 && parentNode[cur] !== -1 && guard++ < 14) {
      const p = parentNode[cur];
      const pBase = p * nodeStride;
      const pName = strings[nodes[pBase + nameIdx]] || nodeTypes[nodes[pBase + typeIdx]] || 'root';
      const edgeLbl = parentEdgeLabel[cur] || '';
      chain.unshift(`${pName}${edgeLbl}`);
      cur = p;
    }
    return chain.join(' -> ');
  };

  const retainers = detachedCandidates.slice(0, maxRetainers).map((c) => ({
    id: c.id,
    name: c.name,
    type: c.type,
    selfSizeBytes: c.selfSizeBytes,
    retainingPath: buildPath(c.nodeOrdinal) || '(unreachable / pending GC)',
  }));

  const topConstructors = Array.from(constructorStats.values())
    .sort((a, b) => b.selfSizeBytes - a.selfSizeBytes)
    .slice(0, 20)
    .map((x) => ({
      constructor: x.name,
      count: x.count,
      selfSizeKB: Number((x.selfSizeBytes / 1024).toFixed(1)),
    }));

  const totalDetachedDomCount = Array.from(constructorStats.values())
    .filter((x) => x.name.startsWith('Detached '))
    .reduce((acc, x) => acc + x.count, 0);

  return {
    totalNodes: nodeCount,
    detachedDomCount: totalDetachedDomCount,
    matchedCount: detachedCandidates.length,
    retainers,
    topConstructors,
  };
}

