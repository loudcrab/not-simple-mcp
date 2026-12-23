// What the person has allowed to a session. Kept until the browser closes, so a restarted service worker still knows it.
import { sessionStore } from '../storage.ts';

export interface Grant {
  sessionId: string;
  /** '' is the visit alone: the agent may open the site and use it, but no tool that needs an answer. */
  toolName: string;
  /** Given for an action that always needs an answer. One for the plain use of a tool does not cover that. */
  sensitive: boolean;
  /** '' for tools that belong to no site. */
  domain: string;
  /** null lasts as long as the browser runs. Compared with the clock at every use, so no timer has to survive. */
  expiresAt: number | null;
}

export class Grants {
  private grants: Grant[] = [];

  async load() {
    this.grants = (await sessionStore.get('nsmGrants')).nsmGrants || [];
  }

  private live = () => this.grants.filter((g) => g.expiresAt === null || Date.now() < g.expiresAt);

  hasTool(sessionId: string, toolName: string, domain: string, sensitive: boolean) {
    return this.live().some(
      (g) => g.sessionId === sessionId && g.toolName === toolName && g.domain === domain && (g.sensitive || !sensitive)
    );
  }

  /** A tool allowed on a site includes the visit. */
  hasSite(sessionId: string, domain: string) {
    return this.live().some((g) => g.sessionId === sessionId && g.domain === domain);
  }

  async add(grant: Omit<Grant, 'domain'>, domains: string[]) {
    const added = domains.map((domain) => ({ ...grant, domain }));
    const isReplaced = (old: Grant) =>
      added.some((g) => g.domain === old.domain && g.sessionId === old.sessionId && g.toolName === old.toolName && (g.sensitive || !old.sensitive));
    // A longer one stays: an answer for an hour must not shorten one for the session.
    const outlives = (old: Grant) => old.expiresAt === null && grant.expiresAt !== null;
    this.grants = [...this.live().filter((old) => !isReplaced(old) || outlives(old)), ...added];
    await sessionStore.set({ nsmGrants: this.grants }).catch(() => {});
  }

  async clear() {
    this.grants = [];
    await sessionStore.remove('nsmGrants').catch(() => {});
  }
}
