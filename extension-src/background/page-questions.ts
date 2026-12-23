import { NsmError } from '../../protocol/errors.ts';

const asking = new Map<number, number>();

/**
 * A question to the person is open in this page until `answer` comes. The mouse and the keyboard of the debugger look
 * real to a page, so no agent may use them there meanwhile: it could press "Allow" itself.
 */
export async function askedInPage<T>(tabId: number | null | undefined, answer: Promise<T>): Promise<T> {
  if (typeof tabId !== 'number') return answer;
  asking.set(tabId, (asking.get(tabId) ?? 0) + 1);
  try {
    return await answer;
  } finally {
    const left = (asking.get(tabId) ?? 1) - 1;
    if (left) asking.set(tabId, left);
    else asking.delete(tabId);
  }
}

export function assertNoQuestion(tabId: number) {
  if (asking.has(tabId)) {
    throw new NsmError('PERMISSION_DENIED', 'PermissionDeniedError: This page shows a question to the user. Nothing can be clicked or typed there until they answer it. Wait for that call to end, then repeat this one.');
  }
}
