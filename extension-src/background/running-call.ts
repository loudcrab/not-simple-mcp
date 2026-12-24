import { NsmError } from '../../protocol/errors.ts';
import type { PageFile } from '../../protocol/messages.ts';

export interface PageDialog {
  type: string;
  message: string;
  defaultPrompt: string;
  url: string;
  tabId?: number;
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
  /** It reads or waits: what the page does now is not its work. */
  onlyLooks = false;
  /** Fails when the page is no longer the one the permission is for. */
  assertPage: () => Promise<void> = async () => {};
  /** The time ran out, and nothing else had stopped the call before. */
  expired = false;
  private reason: Error | null = null;
  private readonly timer?: ReturnType<typeof setTimeout>;
  private readonly waiting = new Set<(reason: Error) => void>();

  constructor(
    sessionId: string,
    { expiresAt = Infinity, readFiles }: { expiresAt?: number; readFiles?: RunningCall['readFiles'] } = {}
  ) {
    this.sessionId = sessionId;
    this.expiresAt = expiresAt;
    this.readFiles = readFiles;
    running.add(this);
    const left = expiresAt - Date.now();
    // A longer timer would fire at once.
    if (left < 2 ** 31) this.timer = setTimeout(() => this.expire(), Math.max(0, left));
  }

  stop(reason: Error) {
    if (this.reason) return;
    this.reason = reason;
    for (const reject of this.waiting) reject(reason);
  }

  private expire() {
    this.expired ||= !this.reason;
    this.stop(outOfTime());
  }

  stopForDialog(dialog: PageDialog, hideText = false) {
    this.dialog = dialog;
    this.stop(dialogError(dialog, hideText));
  }

  /** Runs `undo` if the call stops before the returned function is called. */
  onStop(undo: () => void): () => void {
    this.waiting.add(undo);
    // Already stopped: not before the caller has the function that takes it back.
    if (this.reason) queueMicrotask(() => this.waiting.has(undo) && undo());
    return () => this.waiting.delete(undo);
  }

  /** Call before every step: nothing may start after a cancel or past the deadline. */
  throwIfStopped() {
    if (Date.now() >= this.expiresAt) this.expire();
    if (this.reason) throw this.reason;
  }

  /** Settles with `work`, or fails as soon as the call stops or runs out of time. */
  async race<T>(work: Promise<T>): Promise<T> {
    work.catch(() => {});
    this.throwIfStopped();
    const { promise: stopped, reject } = Promise.withResolvers<never>();
    this.waiting.add(reject);
    try {
      return await Promise.race([work, stopped]);
    } finally {
      this.waiting.delete(reject);
    }
  }

  finish() {
    clearTimeout(this.timer);
    running.delete(this);
  }
}

export const dialogError = (dialog: PageDialog, hideText = false) =>
  new NsmError(
    'DIALOG_OPEN',
    hideText
      ? `DialogOpenError: A dialog (${dialog.type}) is open on a site that is not allowed.`
      : `DialogOpenError: The page is showing a dialog (${dialog.type}): ${JSON.stringify(dialog.message)}. Answer it with handle_dialog, action "respond", then go on.`
  );

const outOfTime = () => new NsmError('TIMEOUT', 'TimeoutError: The call ran out of time.');

export const stoppedByUser = () => new NsmError('CANCELLED', 'CancelledError: The user stopped the agent.');

export function stopCalls(reason: Error, sessionId?: string) {
  for (const call of running) {
    if (sessionId === undefined || call.sessionId === sessionId) call.stop(reason);
  }
}

export const hasRunningCall = (sessionId: string) => [...running].some((call) => call.sessionId === sessionId);

export const holderOf = (tabId: number) => holders.get(tabId);

/** Call right before something is done to the page: it may have gone on, and the person may have closed its site. */
export const assertPage = async (tabId: number) => holders.get(tabId)?.assertPage();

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

const NO_ANSWER = 'The page is busy, or shows a dialog that was open before the agent came to this tab: only the person can close that one.';

export async function withTimeout<T>(what: string, timeoutMs: number, work: Promise<T>): Promise<T> {
  const { promise: late, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(
    () => reject(new NsmError('TIMEOUT', `TimeoutError: ${what} got no answer from the page in ${timeoutMs / 1000}s. ${NO_ANSWER}`)),
    timeoutMs
  );
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A page that is alive answers in milliseconds, a heavy one freezes for seconds. The hub waits 95 s for a call: this leaves
 * room for the steps around the slow one, and the agent is told what was slow.
 */
const PAGE_TIMEOUT_MS = 30_000;
/** For work that may honestly take long: a script of the agent, a heap snapshot, a PDF. Just under the 95 s of the hub. */
export const LONG_TIMEOUT_MS = 90_000;

/** Anything a stuck page could hold forever goes through here, so the call and the tab's queue always end. */
export async function inTab<T>(tabId: number, what: string, start: () => Promise<T>, timeoutMs = PAGE_TIMEOUT_MS): Promise<T> {
  const call = holders.get(tabId);
  call?.throwIfStopped();
  return withTimeout(what, timeoutMs, call ? call.race(start()) : start());
}

/** Puts the page back as it was: started whatever state the call is in, waited for only while the call goes on. */
export async function putBack(tabId: number, ...undo: Promise<unknown>[]): Promise<void> {
  const done = withTimeout('Putting the page back', 2000, Promise.allSettled(undo));
  await (holders.get(tabId)?.race(done) ?? done).catch(() => {});
}
