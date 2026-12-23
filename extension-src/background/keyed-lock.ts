/** Runs the functions given for one key one after another. */
export class KeyedLock<K = number> {
  private readonly tails = new Map<K, Promise<unknown>>();

  async run<T>(key: K, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) || Promise.resolve();
    const { promise: next, resolve: release } = Promise.withResolvers<void>();
    this.tails.set(
      key,
      prev.then(() => next)
    );
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}
