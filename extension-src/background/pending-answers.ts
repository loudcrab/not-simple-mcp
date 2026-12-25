import type { RunningCall } from './running-call.ts';

/** Questions shown to the user, each waiting for its answer or its timeout. */
export class PendingAnswers<T> {
  private readonly waiting = new Map<string, (answer: T) => void>();

  /** `onTimeout` is also the answer when the call that asks is stopped. */
  wait(requestId: string, timeoutMs: number, onTimeout: T, call?: RunningCall): Promise<T> {
    return new Promise((resolve) => {
      const giveUp = () => this.answer(requestId, onTimeout);
      const timer = setTimeout(giveUp, timeoutMs);
      this.waiting.set(requestId, (answer) => {
        clearTimeout(timer);
        unsubscribe?.();
        resolve(answer);
      });
      const unsubscribe = call?.onStop(giveUp);
    });
  }

  answer(requestId: string, answer: T): boolean {
    const resolve = this.waiting.get(requestId);
    if (!resolve) return false;
    this.waiting.delete(requestId);
    resolve(answer);
    return true;
  }
}
