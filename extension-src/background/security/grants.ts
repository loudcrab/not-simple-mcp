// What the person has allowed to a session. Kept until the browser closes, so a restarted service worker still knows it.
import { sessionStore } from '../storage.ts';
import { withoutWww } from './address.ts';

/** A question that is always asked, as it is kept: a script is long, and what is typed may be a secret. */
export async function printOf(covers: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(covers));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface Grant {
  sessionId: string;
  /** The name of a tool is its plain use, the print of a question only that. '' is the visit alone: the agent may open the site. */
  subject: string;
  /** '' for tools that belong to no site. */
  domain: string;
  /** null lasts as long as the browser runs. Compared with the clock at every use, so no timer has to survive. */
  expiresAt: number | null;
}

/** The subject of a visit that is allowed in advance and used up by it: the sites of a plan that was allowed once. */
const ONE_VISIT = 'one visit';

export class Grants {
  private grants: Grant[] = [];

  async load() {
    this.grants = (await sessionStore.get('nsmGrants')).nsmGrants || [];
  }

  private live = () => this.grants.filter((g) => g.expiresAt === null || Date.now() < g.expiresAt);

  has(sessionId: string, subject: string, domain: string) {
    return this.live().some((g) => g.sessionId === sessionId && g.subject === subject && g.domain === withoutWww(domain));
  }

  /** A tool allowed on a site includes the visit. */
  hasSite(sessionId: string, domain: string) {
    return this.live().some((g) => g.sessionId === sessionId && g.domain === withoutWww(domain) && g.subject !== ONE_VISIT);
  }

  /** What is allowed on this site ends some time. */
  endsFor(sessionId: string, domain: string) {
    const here = this.live().filter((g) => g.sessionId === sessionId && g.domain === withoutWww(domain) && g.subject !== ONE_VISIT);
    return here.length > 0 && here.every((g) => g.expiresAt !== null);
  }

  allowVisits(sessionId: string, domains: string[]) {
    return this.add({ sessionId, subject: ONE_VISIT, expiresAt: null }, domains);
  }

  /** False, and nothing is used up, unless every one of the sites may be visited. */
  async takeVisits(sessionId: string, domains: string[]) {
    const taken = this.grants.filter((g) => g.sessionId === sessionId && g.subject === ONE_VISIT && domains.map(withoutWww).includes(g.domain));
    if (new Set(domains.map(withoutWww)).size > taken.length) return false;
    this.grants = this.grants.filter((g) => !taken.includes(g));
    await sessionStore.set({ nsmGrants: this.grants }).catch(() => {});
    return true;
  }

  async add(grant: Omit<Grant, 'domain'>, domains: string[]) {
    const added = domains.map((domain) => ({ ...grant, domain: withoutWww(domain) }));
    const isReplaced = (old: Grant) => added.some((g) => g.domain === old.domain && g.sessionId === old.sessionId && g.subject === old.subject);
    // A longer one stays: an answer for an hour must not shorten one for the session.
    const outlives = (old: Grant) => old.expiresAt === null && grant.expiresAt !== null;
    this.grants = [...this.live().filter((old) => !isReplaced(old) || outlives(old)), ...added];
    await sessionStore.set({ nsmGrants: this.grants }).catch(() => {});
  }

  async clear() {
    this.grants = [];
    await sessionStore.remove('nsmGrants');
  }
}
