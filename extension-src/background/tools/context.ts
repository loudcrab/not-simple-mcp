import type { SoundKind } from '../../shared/messages.ts';
import type { CDPDebuggerManager } from '../cdp-manager.ts';
import type { Screenshot } from '../cdp/screenshots.ts';
import type { RunningCall } from '../running-call.ts';
import type { SecurityManager } from '../security-manager.ts';
import type { TabGroupManager } from '../tab-group-manager.ts';
import type { TabUiOverlayManager } from '../tab-ui-manager.ts';
import type { UserscriptManager } from '../userscript-manager.ts';
import type { DownloadTracker, SessionTraceManager, WorkflowManager } from '../workflow-manager.ts';
import type { GifRecorder } from './gif.ts';

const MAX_CACHED_IMAGES = 50;

/** Screenshots an agent can upload later by their id. */
export class ImageCache {
  private readonly images = new Map<string, Pick<Screenshot, 'base64'>>();
  private counter = 0;

  add(shot: Pick<Screenshot, 'base64'>): string {
    // Not to be guessed: the pictures of all sessions are kept together.
    const imageId = `img_${++this.counter}_${crypto.randomUUID().slice(0, 8)}`;
    this.images.set(imageId, shot);
    if (this.images.size > MAX_CACHED_IMAGES) {
      const oldestKey = this.images.keys().next().value;
      if (oldestKey) this.images.delete(oldestKey);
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
