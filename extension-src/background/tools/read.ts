import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { generateTree, readVisibleText } from '../../page/read.ts';
import { timesTooLarge } from '../cdp/image.ts';
import { runInPage } from '../in-page.ts';
import { MAX_MATCHES, scoreFindItems } from './find.ts';
import { ensureAccessibilityScript, messageOf, NO_TEXT } from './page-scripts.ts';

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

const some = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

export function framesNotRead(frames: string[] = []) {
  if (frames.length === 0) return '';
  const listed = frames.slice(0, 5).join(', ') + (frames.length > 5 ? ', ...' : '');
  return `${some(frames.length, 'frame')} on the page not read (${listed}): take a screenshot and use coordinates there.`;
}

/** What a read left out, in words, or nothing when it covered the page. */
function notShown(...parts: (string | false | undefined)[]): { notShown?: string } {
  const text = parts.filter(Boolean).join(' ');
  return text ? { notShown: text } : {};
}

interface Snapshot {
  signatures: Record<string, string>;
  scroll: number[] | undefined;
}

export class ReadTools {
  /** The last trees of each tab, one per set of parameters that decides which elements are in it: baselines of the next diff. */
  private readonly lastSnapshots = new Map<number, Map<string, Snapshot>>();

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

    const { refSignatures = {}, skipped, scroll, truncated: _said, ...cleanOut } = res;
    const baselines = this.lastSnapshots.get(tabId) ?? new Map<string, Snapshot>();
    this.lastSnapshots.set(tabId, baselines);
    const parameters = `${filter} ${depth} ${refId ?? ''}`;
    const before = baselines.get(parameters);
    baselines.set(parameters, { signatures: refSignatures, scroll });

    const left = notShown(
      !!skipped?.outside && `${some(skipped.outside, 'element')} outside the visible part of the page: scroll, pass ref_id of a container, or use find, which searches the whole page.`,
      !!skipped?.deeper && `${some(skipped.deeper, 'element')} with content below depth ${depth}: raise depth or pass ref_id.`,
      framesNotRead(skipped?.frames)
    );
    if (wantDiff && before) {
      const scrolled = before.scroll?.join() !== scroll?.join();
      return {
        mode: 'diff',
        url: res.url,
        title: res.title,
        viewport: res.viewport,
        ...(scrolled ? { scrolled: 'The page was scrolled since the last read, so elements are also added and removed because they came into view or left it.' } : {}),
        ...computeSnapshotDiff(before.signatures, refSignatures),
        ...left,
      };
    }
    const { width, height } = res.viewport ?? { width: 0, height: 0 };
    const scale = boxes && timesTooLarge(width, height) > 1 ? { coordinates: 'Boxes are CSS pixels, not pixels of a screenshot: send cssPerPixel: 1 with them.' } : {};
    return { ...cleanOut, ...scale, ...left, ...(wantDiff ? { mode: 'full_baseline' } : {}) };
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
    } catch (err) {
      return { ...out, snapshot: { error: `The action is done, but the page could not be read after it: ${messageOf(err)}` } };
    }
  }

  /** Every element of the page a person could get to, for find and smart_act. */
  async listElements(tabId: number) {
    await ensureAccessibilityScript(tabId);
    const tree = await runInPage(tabId, generateTree, 'all', 200, 2_000_000, null, { findData: true });
    if (!tree || tree.error) {
      throw new Error(tree?.error || 'Failed to read page for find');
    }
    return {
      items: tree.items || [],
      viewport: tree.viewport,
      ...notShown(tree.truncated && 'The page is too large: only its first part was searched.', framesNotRead(tree.skipped?.frames)),
    };
  }

  async handleFind(tabId: number, args: { query: string }) {
    const query = String(args.query || '').trim();
    if (!query) throw new Error('query is required for find');
    const { items, ...page } = await this.listElements(tabId);
    const matches = scoreFindItems(items, query);
    return {
      query,
      matchCount: matches.length,
      matches: matches.slice(0, MAX_MATCHES),
      ...page,
      ...(matches.length === 0 ? { hint: 'No element matched. Call read_page and pick the ref yourself.' } : {}),
    };
  }

  async handleGetPageText(tabId: number, args: ToolArgs<'get_page_text'>) {
    const maxChars = typeof args.max_chars === 'number' ? args.max_chars : 50000;
    await ensureAccessibilityScript(tabId);
    const read = await runInPage(tabId, readVisibleText, maxChars);
    if (!read) throw new Error('Failed to read the text of the page');
    const { from, outsideChars, frames, ...text } = read;
    return {
      ...text,
      ...notShown(!text.text && !outsideChars && NO_TEXT, outsideChars > 0 && `Only <${from}> was read: about ${outsideChars} characters of the page are outside it, see read_page.`, framesNotRead(frames)),
    };
  }
}
