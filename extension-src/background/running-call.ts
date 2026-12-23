import { NsmError } from '../../protocol/errors.ts';
import type { PageFile } from '../../protocol/messages.ts';

export interface PageDialog {
  type: string;
  message: string;
  defaultPrompt: string;
  url: string;
}

const running = new Set<RunningCall>();
/** The call that holds each tab: commands sent to the tab belong to it. */
const holders = new Map<number, RunningCall>();

/** One tool call, batch steps included, from its start to its answer. Once stopped it stays stopped. */
export class RunningCall {
  readonly sessionId: string;
  readonly expiresAt: number;
  /** Reads files on the hub's side; only a call that came from the hub has it. */
  readonly readFiles?: (paths: string[]) => Promise<PageFile[]>;
  /** The page opened this dialog during the call, and nothing else can run on the tab until it is answered. */
  dialog: PageDialog | null = null;
  private reason: Error | null = null;
  private readonly waiting = new Set<(reason: Error) => void>();

  constructor(
    sessionId: string,
    { expiresAt = Infinity, readFiles }: { expiresAt?: number; readFiles?: RunningCall['readFiles'] } = {}
  ) {
    this.sessionId = sessionId;
    this.expiresAt = expiresAt;
    this.readFiles = readFiles;
    running.add(this);
  }

  stop(reason: Error) {
    if (this.reason) return;
    this.reason = reason;
    for (const reject of this.waiting) reject(reason);
  }

  stopForDialog(dialog: PageDialog) {
    this.dialog = dialog;
    this.stop(dialogError(dialog));
  }

  /** Runs `undo` if the call stops before the returned function is called. */
  onStop(undo: () => void): () => void {
    if (this.reason) undo();
    this.waiting.add(undo);
    return () => this.waiting.delete(undo);
  }

  /** Call before every step: nothing may start after a cancel or past the deadline. */
  throwIfStopped() {
    if (Date.now() >= this.expiresAt) this.stop(new NsmError('TIMEOUT', 'TimeoutError: The call ran out of time.'));
    if (this.reason) throw this.reason;
  }

  /** Settles with `work`, or fails as soon as the call stops or runs out of time. */
  async race<T>(work: Promise<T>): Promise<T> {
    work.catch(() => {});
    this.throwIfStopped();
    const { promise: stopped, reject } = Promise.withResolvers<never>();
    this.waiting.add(reject);
    const left = this.expiresAt - Date.now();
    const timer = left < 2 ** 31 ? setTimeout(() => this.waiting.has(reject) && this.expire(), left) : undefined;
    try {
      return await Promise.race([work, stopped]);
    } finally {
      clearTimeout(timer);
      this.waiting.delete(reject);
    }
  }

  private expire() {
    try {
      this.throwIfStopped();
    } catch {}
  }

  finish() {
    running.delete(this);
  }
}

export const dialogError = (dialog: PageDialog) =>
  new NsmError(
    'DIALOG_OPEN',
    `DialogOpenError: The page is showing a dialog (${dialog.type}): ${JSON.stringify(dialog.message)}. Answer it with handle_dialog, action "respond", then go on.`
  );

export const stoppedByUser = () => new NsmError('CANCELLED', 'CancelledError: The user stopped the agent.');

export function stopCalls(reason: Error, sessionId?: string) {
  for (const call of running) {
    if (sessionId === undefined || call.sessionId === sessionId) call.stop(reason);
  }
}

export const holderOf = (tabId: number) => holders.get(tabId);

export async function holdTab<T>(tabId: number, call: RunningCall, work: () => Promise<T>): Promise<T> {
  const outer = holders.get(tabId);
  holders.set(tabId, call);
  try {
    return await work();
  } finally {
    if (outer) holders.set(tabId, outer);
    else holders.delete(tabId);
  }
}

export async function withTimeout<T>(what: string, timeoutMs: number, work: Promise<T>): Promise<T> {
  const { promise: late, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(
    () => reject(new NsmError('TIMEOUT', `TimeoutError: ${what} got no answer from the page in ${timeoutMs / 1000}s.`)),
    timeoutMs
  );
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

const PAGE_TIMEOUT_MS = 30_000;

/** Anything a stuck page could hold forever goes through here, so the call and the tab's queue always end. */
export async function inTab<T>(tabId: number, what: string, start: () => Promise<T>, timeoutMs = PAGE_TIMEOUT_MS): Promise<T> {
  const call = holders.get(tabId);
  call?.throwIfStopped();
  return withTimeout(what, timeoutMs, call ? call.race(start()) : start());
}
