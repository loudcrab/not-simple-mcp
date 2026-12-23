/** Questions shown to the user, each waiting for its answer or its timeout. */
export class PendingAnswers<T> {
  private readonly waiting = new Map<string, (answer: T) => void>();

  wait(requestId: string, timeoutMs: number, onTimeout: T): Promise<T> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.answer(requestId, onTimeout), timeoutMs);
      this.waiting.set(requestId, (answer) => {
        clearTimeout(timer);
        resolve(answer);
      });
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
