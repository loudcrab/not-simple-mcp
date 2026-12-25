import type { SoundKind } from '../../shared/messages.ts';
import type { CDPDebuggerManager } from '../cdp-manager.ts';
import { forAgent } from '../cdp/image.ts';
import type { Screenshot } from '../cdp/screenshots.ts';
import type { RunningCall } from '../running-call.ts';
import type { SecurityManager } from '../security-manager.ts';
import type { TabGroupManager } from '../tab-group-manager.ts';
import type { TabUiOverlayManager } from '../tab-ui-manager.ts';
import type { UserscriptManager } from '../userscript-manager.ts';
import type { DownloadTracker, SessionTraceManager, WorkflowManager } from '../workflow-manager.ts';
import type { GifRecorder } from './gif.ts';

const MAX_CACHED_IMAGES = 50;
const MAX_CACHED_CHARS = 64 * 1024 * 1024;

/** Whether a picture goes to a file only: that one keeps its full size. */
export const onlyForFile = ({ savePath, includeBase64 }: { savePath?: string; includeBase64?: boolean }) => Boolean(savePath) && !includeBase64;

const MAX_ANSWER_BYTES = 200 * 1024;

/** Base64 of a PDF or a video says nothing to a model: more than a little of it is given only when it is asked for. */
export function checkFileSize(what: string, { byteLength }: { byteLength: number }, { savePath, includeBase64 }: { savePath?: string; includeBase64?: boolean }) {
  if (byteLength <= MAX_ANSWER_BYTES || savePath || includeBase64) return;
  throw new Error(`The ${what} has ${Math.round(byteLength / 1024)} KB, too much for an answer. Call again with savePath to write it to a file, or with includeBase64=true to get it here.`);
}

/** The visible page as an agent gets it, and how to point at something in it. */
export async function screenshotForAgent({ base64 }: Pick<Screenshot, 'base64'>, fullSize = false) {
  const picture = await forAgent(base64, { fullSize });
  const { cssPerPixel } = picture;
  return {
    ...(cssPerPixel === 1
      ? {}
      : { coordinates: `This picture is ${cssPerPixel} times smaller than the page. Send cssPerPixel: ${cssPerPixel} with every coordinate and region you read from it. Zoom into a region when something is too small to read.` }),
    ...picture,
  };
}

/** Screenshots an agent can upload later by their id, in full size. */
export class ImageCache {
  private readonly images = new Map<string, Pick<Screenshot, 'base64'>>();
  private counter = 0;
  private chars = 0;

  add({ base64 }: Pick<Screenshot, 'base64'>): string {
    // Not to be guessed: the pictures of all sessions are kept together.
    const imageId = `img_${++this.counter}_${crypto.randomUUID().slice(0, 8)}`;
    this.images.set(imageId, { base64 });
    this.chars += base64.length;
    for (const [oldest, image] of this.images) {
      if (oldest === imageId || (this.images.size <= MAX_CACHED_IMAGES && this.chars <= MAX_CACHED_CHARS)) break;
      this.images.delete(oldest);
      this.chars -= image.base64.length;
    }
    return imageId;
  }

  get(imageId: string) {
    return this.images.get(imageId);
  }
}

/** What the tool groups share. */
export interface ToolContext {
  tabGroups: TabGroupManager;
  cdp: CDPDebuggerManager;
  permissions: SecurityManager;
  tabUi: TabUiOverlayManager | null;
  downloads: DownloadTracker;
  traces: SessionTraceManager;
  workflows: WorkflowManager;
  userscripts: UserscriptManager;
  playSound(kind: SoundKind): unknown;
  ensureOffscreen(): Promise<unknown>;
  images: ImageCache;
  gif: GifRecorder;
  execute(sessionId: string, tool: string, args: Record<string, unknown>, options?: { skipLock?: boolean; call?: RunningCall }): Promise<unknown>;
}
