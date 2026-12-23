// How a command reaches the hub. It shows the key only to a genuine one, and is the hub itself when none runs.
import { NsmError } from '../../protocol/errors.ts';
import { NotSimpleMcpCoordinator, hubPort, type HubStatus } from './hub.ts';
import { probeHub, strangerMessage } from './primary-link.ts';
import { loadHubKey } from './state.ts';

/** The extension tries to reach the hub every 6 seconds or more often. */
export const BROWSER_WAIT_MS = 8000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const api = (at: string, body?: unknown, { method = body === undefined ? 'GET' : 'POST', headers = {} } = {}) =>
  fetch(`http://127.0.0.1:${hubPort()}${at}`, {
    method,
    headers: { Authorization: `Bearer ${loadHubKey()}`, 'Content-Type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

export const hubStatus = async () => (await (await api('/api/status')).json()) as HubStatus;

/**
 * Runs `work` with a hub on the port. Without a running one this process is the hub until `work` is done:
 * nothing stays behind that nobody started, holds the port after an update or keeps the caller waiting.
 */
export async function withHub<T>(work: (own: boolean) => Promise<T>): Promise<T> {
  const { running, genuine, status } = await probeHub(hubPort());
  if (running && !genuine) throw new NsmError('NOT_CONNECTED', strangerMessage(hubPort(), status));
  if (running) return work(false);
  const hub = new NotSimpleMcpCoordinator();
  await hub.start();
  try {
    return await work(true);
  } finally {
    // Another command may have found this hub meanwhile.
    while (hub.busy) await sleep(50);
    await hub.close();
  }
}

/** Gives a browser that can connect the time to do it. */
export async function browserStatus(): Promise<HubStatus> {
  let status = await hubStatus();
  if (status.pairedBrowsers.length === 0 && !status.oldExtensionsAllowed) return status;
  let late = false;
  const timer = setTimeout(() => (late = true), BROWSER_WAIT_MS);
  while (!status.extensionConnected && !late) {
    await sleep(100);
    status = await hubStatus();
  }
  clearTimeout(timer);
  return status;
}
