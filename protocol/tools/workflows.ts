import * as z from 'zod';
import { defineTool, freeObject, overwrite } from '../define.ts';

/** Published as required; the handler has a default. */
const recorderAction = z.enum([
  'start',
  'pause',
  'resume',
  'stop',
  'list',
  'get',
  'save',
  'delete',
  'run',
  'to_batch',
  'export_playwright',
  'schedule',
  'unschedule',
  'list_schedules',
]);

export const workflow_recorder = defineTool({
  name: 'workflow_recorder',
  description:
    'Human Workflow Recorder, Macro Replay, Playwright Codegen & Chrome Alarm Scheduler: record human clicks/inputs/navigations (skipping passwords/secrets), export ready-to-run Playwright .spec.ts tests (export_playwright), convert to browser_batch, replay with {{var}} templates, or schedule via chrome.alarms.',
  scope: 'session',
  risk: ({ action }) => (['run', 'schedule'].includes(String(action)) ? 'interact' : 'safe_read'),
  params: {
    action: recorderAction,
    tabId: z.number().optional(),
    workflowId: z.string().optional(),
    name: z.string().optional(),
    testName: z.string().describe('Test title when action="export_playwright".').optional(),
    framework: z.enum(['playwright', 'vitest']).optional(),
    savePath: z.string().describe('Optional local disk path to save generated .spec.ts file.').optional(),
    overwrite,
    skipSensitiveInputs: z.boolean().describe('Skip recording password/card/token inputs (default: true).').optional(),
    save: z.boolean().describe('Persist workflow when stopping recording (default: true).').optional(),
    startUrl: z.string().optional(),
    steps: z.array(freeObject()).optional(),
    variables: freeObject().describe('Key-value map for {{placeholder}} substitution during action="run".').optional(),
    intervalMinutes: z.number().describe('Recurring period in minutes for action="schedule".').optional(),
    dailyAt: z.string().describe('Daily local wall-clock time "HH:MM" for action="schedule".').optional(),
    lifecycle: z.enum(['ephemeral', 'auto', 'keep']).optional(),
    scheduleId: z.string().optional(),
  },
  hidden: {
    action: recorderAction.optional(),
    id: z.string().optional(),
    createdAt: z.number().optional(),
  },
});

export const session_trace = defineTool({
  name: 'session_trace',
  description:
    'Export high-precision JSONL waterfall execution spans across tool calls (supports savePath straight to disk), list recent spans, clear trace history, or toggle the live in-page Performance Trace Pill.',
  scope: 'session',
  risk: 'safe_read',
  savePathNeedsBase64: true,
  params: {
    action: z.enum(['export_jsonl', 'list_spans', 'clear', 'toggle_pill']).optional(),
    allSessions: z.boolean().describe('Include spans from all concurrent agent sessions (default: false).').optional(),
    targetSessionId: z.string().optional(),
    limit: z.number().optional(),
    enabled: z.boolean().describe('Show or hide the live Trace Pill when action="toggle_pill".').optional(),
    tabId: z.number().optional(),
    savePath: z.string().describe('Optional local disk path to write the .jsonl waterfall trace.').optional(),
    overwrite,
  },
});
