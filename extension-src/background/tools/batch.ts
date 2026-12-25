import { NsmError } from '../../../protocol/errors.ts';
import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { tabWithoutSecret } from '../in-page.ts';
import type { RunningCall } from '../running-call.ts';
import { tellPage } from '../to-page.ts';
import { screenshotForAgent, type ToolContext } from './context.ts';
import { messageOf, waitForTabLoad } from './page-scripts.ts';

type BatchArgs = Omit<ToolArgs<'browser_batch'>, 'tabId'>;
type BatchStep = BatchArgs['steps'][number];

const argsOf = (step: BatchStep): Record<string, unknown> => step.arguments || step.args || {};
const namedTab = (step: BatchStep) => step.tabId ?? argsOf(step).tabId;
const tabOf = (step: BatchStep, batchTabId: number) => Number(namedTab(step) ?? batchTabId);
/** Without a tab these mean a new one, no tab at all, or one of the person: not the page the batch works on. */
const NOT_ON_BATCH_TAB = new Set(['web_search', 'tabs_manage_mcp', 'request_user_tab']);
const isOnBatchTab = (tool: string, step: BatchStep) => !NOT_ON_BATCH_TAB.has(tool) || argsOf(step).action === 'present_result';

/** Every tab a batch touches, nested batches included, in ascending order. */
export function tabsOfBatch(args: Record<string, unknown>, tabId: number): number[] {
  const found = new Set([tabId]);
  const visit = (steps: unknown, batchTabId: number) => {
    if (!Array.isArray(steps)) return;
    for (const step of steps as BatchStep[]) {
      const stepTabId = tabOf(step, batchTabId);
      found.add(stepTabId);
      visit(argsOf(step).steps, stepTabId);
    }
  };
  visit(args.steps, tabId);
  return [...found].sort((a, b) => a - b);
}

export class BatchTools {
  constructor(private readonly ctx: ToolContext) {}

  async handleBrowserBatch(sessionId: string, batchTabId: number, args: BatchArgs, call?: RunningCall) {
    const steps = args.steps;
    if (!Array.isArray(steps) || steps.length === 0) {
      throw new Error('steps array is required for browser_batch');
    }
    const screenshotOnFailure = args.screenshotOnFailure !== false;

    // An address, a picture or a message is only for a tab the session may use at that moment.
    const ownTab = (tabId: number) =>
      this.ctx.tabGroups.assertTabConfinement(sessionId, tabId).then(({ tab }) => tab, () => null);
    const addressOf = async (tab: chrome.tabs.Tab | null) => {
      if (this.ctx.permissions.isUrlBlocked(tab?.url)) return 'a closed site';
      return tab?.url ? (await tabWithoutSecret(tab.id as number, { title: '', url: tab.url })).url : '';
    };
    const told = new Set<number>();
    const results: object[] = [];
    let failureShot: { about: object; base64: string; mimeType: string } | null = null;
    try {
      for (let i = 0; i < steps.length; i++) {
        // What was done before the dialog is still the answer.
        if (call?.dialog) break;
        call?.throwIfStopped();
        const step = steps[i];
        const stepTool = step.tool || step.name || '';
        const tabId = tabOf(step, batchTabId);
        const stepArgs = { ...argsOf(step), tabId: namedTab(step) != null || isOnBatchTab(stepTool, step) ? tabId : undefined };
        const where = tabId === batchTabId ? {} : { tabId };
        const beforeTab = await ownTab(tabId);
        const urlBefore = await addressOf(beforeTab);

        if (beforeTab) {
          told.add(tabId);
          await tellPage(tabId, {
            type: 'UPDATE_PHANTOM_CURSOR_STEP',
            step: i + 1,
            total: steps.length,
            tool: stepTool,
          });
        }

        try {
          // The dispatcher already holds the locks of all tabs of the batch
          const res = await this.ctx.execute(sessionId, stepTool, stepArgs, { skipLock: true, call });
          results.push({ step: i + 1, tool: stepTool, ...where, status: 'ok', result: res });
          await waitForTabLoad(tabId, 3000);
        } catch (err) {
          if (call?.dialog) break;
          call?.throwIfStopped();
          const afterTab = await ownTab(tabId);
          const urlAfter = await addressOf(afterTab);

          const redirected = Boolean(urlBefore && urlAfter && urlBefore !== urlAfter && stepTool !== 'navigate');
          const msg = messageOf(err);
          const stepErr: Record<string, unknown> = {
            step: i + 1,
            tool: stepTool,
            ...where,
            status: 'error',
            error: redirected ? `${msg} (Note: page redirected from ${urlBefore} to ${urlAfter})` : msg,
            ...(beforeTab ? { urlAtFailure: urlAfter || urlBefore } : {}),
          };
          if (screenshotOnFailure && afterTab && !(err instanceof NsmError && err.code === 'DIALOG_OPEN')) {
            const shot = await this.ctx.cdp.captureScreenshot(tabId, { format: 'png' }).catch((reason) => {
              stepErr.screenshotError = messageOf(reason);
            });
            if (shot?.base64) {
              const imageId = this.ctx.images.add(shot);
              const { base64, mimeType, ...scale } = await screenshotForAgent(shot);
              failureShot = {
                about: {
                  imageId,
                  failedStep: i + 1,
                  viewportWidth: shot.viewportWidth,
                  viewportHeight: shot.viewportHeight,
                  ...(shot.note ? { note: shot.note } : {}),
                  ...scale,
                },
                base64,
                mimeType,
              };
              stepErr.screenshotImageId = imageId;
            }
          }
          results.push(stepErr);
          if (args.stopOnError !== false) break;
        }
      }
    } finally {
      for (const tabId of told) await tellPage(tabId, { type: 'UPDATE_PHANTOM_CURSOR_STEP', step: 0, total: 0 });
    }

    return {
      tabId: batchTabId,
      executedSteps: results.length,
      totalSteps: steps.length,
      results,
      ...(failureShot
        ? {
            failureScreenshot: failureShot.about,
            base64: failureShot.base64,
            mimeType: failureShot.mimeType,
          }
        : {}),
    };
  }
}
