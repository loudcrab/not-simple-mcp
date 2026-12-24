import type { ApprovalDecision } from './messages.ts';

/** The answers to a question, in the order every place shows them: [answer, look, text]. */
export const ANSWERS = [
  ['allow_once', 'accent', 'allow_once'],
  ['deny', 'danger', 'deny_btn'],
  ['allow_hour', '', 'allow_hour'],
  ['allow_session', '', 'allow_session'],
  ['allow_domain', '', 'allow_domain'],
] as const satisfies [ApprovalDecision, string, string][];
