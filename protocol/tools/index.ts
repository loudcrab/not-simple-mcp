import { tabs_context_mcp, tabs_create_mcp, tabs_manage_mcp, request_user_tab, resize_window, browser_targets } from './tabs.ts';
import { navigate, wait_for } from './navigation.ts';
import { find, smart_act, form_input, computer, javascript_tool, upload_image, file_upload, browser_batch, handle_dialog } from './input.ts';
import { extract_markdown, semantic_tab_search, read_page, get_page_text } from './read.ts';
import { web_search, parallel_extract } from './research.ts';
import { read_console_messages, read_network_requests, read_network_body, network_intercept } from './network.ts';
import { capture_page, gif_creator } from './capture.ts';
import { emulate_environment, memory_diagnostics, set_logpoints, wipe_logs, configure_webauthn } from './cdp-advanced.ts';
import { a11y_seo_audit, performance_audit, inspect_element, page_annotate } from './audits.ts';
import { storage_manager, chrome_context } from './storage.ts';
import { workflow_recorder, session_trace } from './workflows.ts';
import { userscript_manager } from './userscripts.ts';
import { tab_ui_overlay, pick_from_page, protected_input, execute_page_tool, update_plan } from './ui.ts';
import type { ToolArgsOf, ToolScope } from '../define.ts';

/** Every tool, in the order tools/list publishes them. */
export const TOOLS = {
  tabs_context_mcp,
  tabs_create_mcp,
  tabs_manage_mcp,
  web_search,
  parallel_extract,
  extract_markdown,
  semantic_tab_search,
  navigate,
  wait_for,
  read_page,
  find,
  smart_act,
  form_input,
  computer,
  javascript_tool,
  get_page_text,
  read_console_messages,
  read_network_requests,
  read_network_body,
  network_intercept,
  emulate_environment,
  capture_page,
  handle_dialog,
  a11y_seo_audit,
  performance_audit,
  memory_diagnostics,
  inspect_element,
  page_annotate,
  storage_manager,
  chrome_context,
  resize_window,
  upload_image,
  file_upload,
  gif_creator,
  browser_batch,
  tab_ui_overlay,
  request_user_tab,
  pick_from_page,
  protected_input,
  workflow_recorder,
  execute_page_tool,
  browser_targets,
  update_plan,
  session_trace,
  set_logpoints,
  wipe_logs,
  configure_webauthn,
  userscript_manager,
} as const;

export type ToolName = keyof typeof TOOLS;
export type ToolArgs<N extends ToolName> = ToolArgsOf<(typeof TOOLS)[N]>;
export type ToolsInScope<S extends ToolScope> = {
  [N in ToolName]: (typeof TOOLS)[N]['scope'] extends S ? N : never;
}[ToolName];

export const isToolName = (name: unknown): name is ToolName => typeof name === 'string' && Object.hasOwn(TOOLS, name);
