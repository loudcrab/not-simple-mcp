// `not-simple-mcp setup`: from a fresh download to a paired browser. Running it again changes nothing.
import { VERSION } from '../../../protocol/version.ts';
import { api, browserStatus, withHub } from '../hub-client.ts';
import type { PairedBrowser } from '../browsers.ts';
import { registerNativeHost } from '../native-host.ts';
import { loadPairings } from '../state.ts';
import { findAgents, installSkill, register, serverEntry, skillFile } from './agents.ts';
import { checkHub, report } from './doctor.ts';

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

type PairAnswer = { ok: boolean; error?: string; paired?: boolean; alreadyUsed?: boolean; browser?: PairedBrowser };

async function pair(code: string): Promise<string> {
  const answer = (await (await api('/api/pair', { code })).json()) as PairAnswer;
  if (!answer.ok) throw new Error(answer.error);
  if (!answer.paired) {
    throw new Error('no browser used this code within a minute. Is Chrome open? A code lives for 15 minutes and works once: take a new one from the extension');
  }
  const { label, browserId } = answer.browser as PairedBrowser;
  if (!answer.alreadyUsed) return `paired with ${label}`;
  const { browsers } = await browserStatus();
  if (browsers.some((b) => b.browserId === browserId && b.paired)) return `unchanged, ${label} is paired`;
  throw new Error(`${label} used this code before and is not connected now. If its extension asks for pairing, take a new code from there`);
}

/** Every part is tried, whatever happens to the others. Returns whether all of them worked. */
export async function setup(entry: string, { code, nativeHost = false, hostsKey }: { code?: string; nativeHost?: boolean; hostsKey?: string } = {}): Promise<boolean> {
  let ok = true;
  const step = async (name: string, act: () => string | Promise<string>) => {
    try {
      console.log(`  ✔ ${name}: ${await act()}`);
    } catch (err) {
      ok = false;
      console.log(`  ✖ ${name}: ${messageOf(err)}`);
    }
  };

  console.log(`Not Simple MCP setup v${VERSION}`);
  const agents = findAgents();
  const restart: string[] = [];
  for (const agent of agents) {
    await step(agent.name, () => {
      try {
        const { changed, copy } = register(agent, entry);
        if (!changed) return `unchanged, ${agent.config}`;
        restart.push(agent.name);
        return `added to ${agent.config}${copy ? `, the old file is ${copy}` : ''}`;
      } catch (err) {
        throw new Error(`${agent.config} is not changed: ${messageOf(err)}`);
      }
    });
    await step(`${agent.name} skill`, () => `${installSkill(agent, entry) ? 'installed' : 'unchanged'}, ${skillFile(agent)}`);
  }

  if (restart.length) console.log(`\nRestart ${restart.join(', ')}: an agent reads its servers when it starts.`);
  console.log(`Another MCP client takes this entry: ${JSON.stringify({ mcpServers: { 'not-simple-mcp': serverEntry(entry) } })}\n`);

  const withBrowser = async (own: boolean) => {
    if (code) await step('Pairing', () => pair(code));
    if (nativeHost) {
      await step('Native host', () => {
        const ids = [...new Set(Object.values(loadPairings()?.browsers ?? {}).flatMap((b) => b.extensionId ?? []))];
        if (!ids.length) throw new Error('pair a browser first: Chrome lets only an extension with a known id start the host');
        registerNativeHost(entry, ids, hostsKey);
        return 'registered for the current user';
      });
    }
    report(entry, await checkHub(own));
  };
  await withHub(withBrowser).catch((err: Error) => {
    ok = false;
    console.log(`  ✖ Hub: ${err.message}`);
  });
  return ok;
}
