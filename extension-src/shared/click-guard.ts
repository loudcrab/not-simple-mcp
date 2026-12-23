const SETTLE_MS = 500;

/**
 * Stands before every answer to a question. When a question comes, goes or moves, the next click may still be meant for what
 * was there: the second half of a double click, or a click that had begun. One guard for all questions in one place.
 */
export class ClickGuard {
  private changedAt = performance.now();

  changed() {
    this.changedAt = performance.now();
  }

  /** Does this click mean what it hits? */
  counts() {
    return performance.now() - this.changedAt > SETTLE_MS;
  }
}
