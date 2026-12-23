/** Runs the functions given for one key one after another. */
export class KeyedLock<K = number> {
  private readonly tails = new Map<K, Promise<unknown>>();

  /** `wait` may give up on the turn; the ones behind still wait for those before. */
  async run<T>(key: K, fn: () => Promise<T>, wait = (turn: Promise<unknown>) => turn): Promise<T> {
    const prev = this.tails.get(key) || Promise.resolve();
    const { promise: next, resolve: release } = Promise.withResolvers<void>();
    this.tails.set(
      key,
      prev.then(() => next)
    );
    try {
      await wait(prev);
      return await fn();
    } finally {
      release();
    }
  }
}
