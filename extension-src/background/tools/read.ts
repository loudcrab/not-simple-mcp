import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { generateTree, readVisibleText } from '../../page/read.ts';
import { runInPage } from '../in-page.ts';
import { scoreFindItems } from './find.ts';
import { ensureAccessibilityScript } from './page-scripts.ts';

export function computeSnapshotDiff(
  prevSignatures: Record<string, string> = {},
  nextSignatures: Record<string, string> = {}
) {
  const added: string[] = [];
  const changed: string[] = [];
  const removed: string[] = [];
  let unchangedCount = 0;

  for (const [ref, nextLine] of Object.entries(nextSignatures)) {
    if (!(ref in prevSignatures)) {
      added.push(`+ ${nextLine}`);
    } else if (prevSignatures[ref] !== nextLine) {
      changed.push(`~ ${nextLine} (was: ${prevSignatures[ref]})`);
    } else {
      unchangedCount++;
    }
  }

  for (const [ref, prevLine] of Object.entries(prevSignatures)) {
    if (!(ref in nextSignatures)) {
      removed.push(`- ${prevLine}`);
    }
  }

  const diffLines = [...added.slice(0, 120), ...changed.slice(0, 120), ...removed.slice(0, 80)];
  return {
    addedCount: added.length,
    changedCount: changed.length,
    removedCount: removed.length,
    unchangedCount,
    diffText: diffLines.length > 0 ? diffLines.join('\n') : '(no visible accessibility changes)',
    added: added.slice(0, 80),
    changed: changed.slice(0, 80),
    removed: removed.slice(0, 60),
  };
}

export class ReadTools {
  /** The last tree of each tab, the baseline of the next diff. */
  private readonly lastSnapshots = new Map<number, Record<string, string>>();

  forgetSnapshot(tabId: number) {
    this.lastSnapshots.delete(tabId);
  }

  async handleReadPage(tabId: number, args: Partial<ToolArgs<'read_page'>>) {
    await ensureAccessibilityScript(tabId);
    const filter = args.filter || 'all';
    const depth = typeof args.depth === 'number' ? args.depth : 15;
    const maxChars = typeof args.max_chars === 'number' ? args.max_chars : 50000;
    const refId = args.ref_id || null;
    const boxes = Boolean(args.boxes);
    const wantDiff = Boolean(args.diff || args.mode === 'diff');

    const res = await runInPage(tabId, generateTree, filter, depth, maxChars, refId, { boxes, snapshotMap: true });
    if (!res) throw new Error('Failed to generate accessibility tree');
    if (res.error) throw new Error(res.error);

    const prevSignatures = this.lastSnapshots.get(tabId) || null;
    if (res.refSignatures && !refId) {
      this.lastSnapshots.set(tabId, res.refSignatures);
    }

    if (wantDiff && prevSignatures) {
      const diff = computeSnapshotDiff(prevSignatures, res.refSignatures || {});
      return {
        mode: 'diff',
        url: res.url,
        title: res.title,
        viewport: res.viewport,
        ...diff,
      };
    }

    const { refSignatures: _omit, ...cleanOut } = res;
    return wantDiff ? { ...cleanOut, mode: 'full_baseline' } : cleanOut;
  }

  async maybeAttachActionSnapshot<T extends object>(
    tabId: number,
    includeSnapshot: string | undefined,
    out: T
  ): Promise<T & { snapshot?: unknown }> {
    if (!includeSnapshot || includeSnapshot === 'none') {
      return out;
    }
    await new Promise((r) => setTimeout(r, 120));
    try {
      const snapshot = await this.handleReadPage(tabId, {
        diff: includeSnapshot === 'diff',
        filter: includeSnapshot === 'interactive' ? 'interactive' : 'all',
      });
      return { ...out, snapshot };
    } catch {}
    return out;
  }

  async handleFind(tabId: number, args: { query: string }) {
    const query = String(args.query || '').trim();
    if (!query) throw new Error('query is required for find');

    await ensureAccessibilityScript(tabId);
    const treeData = await runInPage(tabId, generateTree, 'all', 15, 50000, null, { findData: true });
    if (!treeData || treeData.error) {
      throw new Error(treeData?.error || 'Failed to read page for find');
    }

    const matches = scoreFindItems(treeData.items || [], query);

    return {
      query,
      matchCount: matches.length,
      matches,
      viewport: treeData.viewport,
      ...(matches.length === 0 ? { hint: 'No element matched. Call read_page and pick the ref yourself.' } : {}),
    };
  }

  async handleGetPageText(tabId: number, args: ToolArgs<'get_page_text'>) {
    const maxChars = typeof args.max_chars === 'number' ? args.max_chars : 50000;
    await ensureAccessibilityScript(tabId);
    return (await runInPage(tabId, readVisibleText, maxChars)) || { text: '' };
  }
}
