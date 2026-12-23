// Questions to the person: one queue, shown in several places at once and answered in any of them.
import type { ApprovalDecision } from '../../shared/messages.ts';
import type { RunningCall } from '../running-call.ts';

export interface Question {
  agentName: string;
  toolName: string;
  domain: string;
  riskTier: string;
  summary: string;
  detailPreview: string;
  sessionId: string;
  tabId: number | null | undefined;
}
export type Approval = Question & { requestId: string; createdAt: number };
export type Answer = ApprovalDecision | 'deny_timeout' | 'emergency_stop';

/** A place that shows questions. The answer comes back through `Approvals.answer`. */
export interface ApprovalSurface {
  show(approval: Approval): unknown;
  /** Answered here or elsewhere, cancelled or too old. The call goes on once every surface is done. */
  hide(approval: Approval): unknown;
}

const ANSWER_TIMEOUT_MS = 90_000;

/** Without the signs that turn the direction of a text: names of pages and agents could show their letters in another order with them. */
export const withoutTurns = (text: string) => text.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');

export class Approvals {
  private readonly pending = new Map<string, { approval: Approval; resolve(answer: Answer): void }>();
  private readonly surfaces: ApprovalSurface[] = [];

  addSurface(surface: ApprovalSurface) {
    this.surfaces.push(surface);
  }

  /** Fails when the call that asks is stopped. */
  async ask(question: Question, call?: RunningCall): Promise<Answer> {
    const requestId = `perm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const [agentName, summary, detailPreview] = [question.agentName, question.summary, question.detailPreview].map(withoutTurns);
    const approval = { ...question, agentName, summary, detailPreview, requestId, createdAt: Date.now() };
    const { promise: answer, resolve } = Promise.withResolvers<Answer>();
    this.pending.set(requestId, { approval, resolve });
    const timer = setTimeout(() => resolve('deny_timeout'), ANSWER_TIMEOUT_MS);
    try {
      void this.each((surface) => surface.show(approval));
      return await (call?.race(answer) ?? answer);
    } finally {
      clearTimeout(timer);
      this.pending.delete(requestId);
      await this.each((surface) => surface.hide(approval));
    }
  }

  /** A surface that fails must not keep the question from the others. */
  private each(act: (surface: ApprovalSurface) => unknown) {
    return Promise.all(this.surfaces.map(async (surface) => act(surface)).map((done) => done.catch(() => {})));
  }

  /** False when nobody waits for this answer any more. */
  answer(requestId: string, answer: Answer): boolean {
    const waiting = this.pending.get(requestId);
    waiting?.resolve(answer);
    return Boolean(waiting);
  }

  answerAll(answer: Answer) {
    for (const { resolve } of this.pending.values()) resolve(answer);
  }

  list = (): Approval[] => [...this.pending.values()].map(({ approval }) => approval);
}
