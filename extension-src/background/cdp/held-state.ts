interface Kind {
  name: string;
  byTab: Map<number, unknown>;
  end(tabId: number): void;
}

/** What the agent has set on a tab and only an attached debugger keeps: mocks, emulation, a running recording. */
export class HeldState {
  private readonly kinds: Kind[] = [];
  /** Gone without the agent's doing, and it has not been told yet. */
  private readonly lost = new Map<number, Set<string>>();

  /** `byTab` has an entry for as long as something is set on that tab. `name` is what the agent reads. */
  register(name: string, byTab: Map<number, unknown>, end: Kind['end'] = (tabId) => void byTab.delete(tabId)): void {
    this.kinds.push({ name, byTab, end });
  }

  on(tabId: number): string[] {
    return this.kinds.filter(({ byTab }) => byTab.has(tabId)).map(({ name }) => name);
  }

  /** The debugger has left the tab. */
  drop(tabId: number): void {
    const names = this.on(tabId);
    for (const kind of this.kinds) kind.end(tabId);
    this.recall(tabId, names);
  }

  tabClosed(tabId: number): void {
    for (const kind of this.kinds) kind.end(tabId);
    this.lost.delete(tabId);
  }

  /** `known` is what `record` gave after the last call: a restarted service worker has nothing else to compare with. */
  recall(tabId: number, known: string[] = []): void {
    const on = this.on(tabId);
    const gone = known.filter((name) => !on.includes(name));
    if (gone.length) this.lost.set(tabId, new Set([...(this.lost.get(tabId) ?? []), ...gone]));
  }

  record(tabId: number): string[] {
    return [...this.on(tabId), ...(this.lost.get(tabId) ?? [])];
  }

  takeLost(tabId: number): string[] {
    const names = [...(this.lost.get(tabId) ?? [])];
    this.lost.delete(tabId);
    return names;
  }
}
