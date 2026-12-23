import type { CdpSession } from './session.ts';

/** What makes the code unreadable, or null. The page of the tab only reads it, nothing runs. */
export async function syntaxError(session: CdpSession, tabId: number, code: string): Promise<string | null> {
  const compiled = await session.sendCommand<{ exceptionDetails?: { text?: string; exception?: { description?: string } } }>(
    tabId,
    'Runtime.compileScript',
    { expression: code, sourceURL: '', persistScript: false }
  );
  const problem = compiled?.exceptionDetails;
  return problem ? problem.exception?.description || problem.text || 'SyntaxError' : null;
}
