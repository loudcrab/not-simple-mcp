import type { ToolArgs } from '../../../protocol/tools/index.ts';
import type { Screenshot } from '../cdp/screenshots.ts';
import type { RunningCall } from '../running-call.ts';
import { tellPage } from '../to-page.ts';
import type { ToolContext } from './context.ts';
import { messageOf, waitForTabLoad } from './page-scripts.ts';

export class BatchTools {
  constructor(private readonly ctx: ToolContext) {}

  async handleBrowserBatch(sessionId: string, tabId: number, args: Omit<ToolArgs<'browser_batch'>, 'tabId'>, call?: RunningCall) {
    const steps = args.steps;
    if (!Array.isArray(steps) || steps.length === 0) {
      throw new Error('steps array is required for browser_batch');
    }
    const screenshotOnFailure = args.screenshotOnFailure !== false;

    const results: object[] = [];
    let failureShot: { imageId: string; failedStep: number; shot: Screenshot } | null = null;
    try {
      for (let i = 0; i < steps.length; i++) {
        call?.throwIfStopped();
        const step = steps[i];
        const stepTool = step.tool || step.name || '';
        const stepArgs = { ...(step.arguments || step.args || {}), tabId };
        const beforeTab =
          typeof chrome !== 'undefined' ? await chrome.tabs?.get?.(tabId).catch(() => null) : null;
        const urlBefore = beforeTab?.url || '';

        if (typeof chrome !== 'undefined' && chrome.tabs) {
          await tellPage(tabId, {
            type: 'UPDATE_PHANTOM_CURSOR_STEP',
            step: i + 1,
            total: steps.length,
            tool: stepTool,
          });
        }

        try {
          // Recursive call skips re-acquiring tab lock since browser_batch already holds it
          const res = await this.ctx.execute(sessionId, stepTool, stepArgs, { skipLock: true, call });
          results.push({ step: i + 1, tool: stepTool, status: 'ok', result: res });
          if (call?.dialog) break;
          await waitForTabLoad(tabId, 3000);
        } catch (err) {
          call?.throwIfStopped();
          const afterTab =
            typeof chrome !== 'undefined' ? await chrome.tabs?.get?.(tabId).catch(() => null) : null;
          const urlAfter = afterTab?.url || '';
          const redirected = Boolean(urlBefore && urlAfter && urlBefore !== urlAfter && stepTool !== 'navigate');
          const msg = messageOf(err);
          const stepErr: Record<string, unknown> = {
            step: i + 1,
            tool: stepTool,
            status: 'error',
            error: redirected ? `${msg} (Note: page redirected from ${urlBefore} to ${urlAfter})` : msg,
            urlAtFailure: urlAfter || urlBefore,
          };
          if (screenshotOnFailure && this.ctx.cdp?.captureScreenshot) {
            const shot = await this.ctx.cdp.captureScreenshot(tabId, { format: 'png' }).catch(() => null);
            if (shot?.base64) {
              const imageId = this.ctx.images.add(shot);
              failureShot = { imageId, failedStep: i + 1, shot };
              stepErr.screenshotImageId = imageId;
            }
          }
          results.push(stepErr);
          if (args.stopOnError !== false) break;
        }
      }
    } finally {
      if (typeof chrome !== 'undefined' && chrome.tabs) {
        await tellPage(tabId, { type: 'UPDATE_PHANTOM_CURSOR_STEP', step: 0, total: 0 });
      }
    }

    return {
      tabId,
      executedSteps: results.length,
      totalSteps: steps.length,
      results,
      ...(failureShot
        ? {
            failureScreenshot: {
              imageId: failureShot.imageId,
              failedStep: failureShot.failedStep,
              viewportWidth: failureShot.shot.viewportWidth,
              viewportHeight: failureShot.shot.viewportHeight,
            },
            base64: failureShot.shot.base64,
            mimeType: 'image/png',
          }
        : {}),
    };
  }
}
