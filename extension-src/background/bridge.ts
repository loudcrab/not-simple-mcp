// Keeps this browser connected to the hub: which secret to use, pairing by code, what is wrong when it does not work.
import { newPairingCode } from '../../protocol/handshake.ts';
import { type ExtensionToHub, HubToExtension, PAIRING_CODE_TTL_MS, parseMessage, PROTOCOL_VERSION, RECONNECT_GRACE_MS } from '../../protocol/messages.ts';
import { HubCalls } from './hub-calls.ts';
import { hubAddress, type HubPipe, LinkError, meet, nativeAllowed, openNative, openSocket, shakeHands } from './hub-link.ts';
import { localStore, sessionStore } from './storage.ts';

const DEFAULT_URL = 'ws://127.0.0.1:18991/extension';
/** `setup` and `doctor` wait 8 seconds for the browser. */
const MAX_PAUSE_MS = 5000;

/** 'connecting' only until the first try has ended, and after the person has asked for a new one. */
export type Health = 'connecting' | 'connected' | 'no-hub' | 'unpaired' | 'unauthorized' | 'version-mismatch';

export interface PairingCode {
  code: string;
  expiresAt: number;
}

interface BridgeDeps {
  execute: ConstructorParameters<typeof HubCalls>[0];
  onAgentLeft(sessionId: string): Promise<unknown>;
  onHealth(health: Health): void;
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));
/** A used code is no state of its own: there is a new one already. */
const problemOf = (err: unknown): Health => (!(err instanceof LinkError) ? 'no-hub' : err.problem === 'code-used' ? 'unpaired' : err.problem);

export class HubBridge {
  health: Health = 'connecting';
  /** What went wrong, in English: an agent reads it too. */
  private detail = '';
  private url = DEFAULT_URL;
  private hubVersion = '';
  private browserId = '';
  private browserLabel = '';
  private key = '';
  /** The hub does not know the stored key. It stays: this may be another hub, or a broken file. */
  private keyRefused = false;
  private pairing: PairingCode | null = null;
  /** The host is a process: one start for each lost connection, or a broken one would start every few seconds. */
  private hostTried = false;
  private hostProblem = '';

  private loading?: Promise<void>;
  private started = false;
  private pipe: HubPipe | null = null;
  private attempt = new AbortController();
  private endPause = () => {};
  private graceTimer?: ReturnType<typeof setTimeout>;
  private readonly calls: HubCalls;

  constructor(private readonly deps: BridgeDeps) {
    this.calls = new HubCalls(deps.execute, (frame) => {
      this.pipe?.send(frame);
      return this.pipe !== null;
    });
  }

  /** Chrome starts the worker for several reasons at once, so it may be called more than once. */
  async start() {
    this.loading ??= this.load();
    try {
      await this.loading;
    } catch (err) {
      this.loading = undefined;
      throw err;
    }
    if (this.started) return;
    this.started = true;
    void this.keepConnected();
  }

  private async load() {
    const stored = await localStore.get('nsmBridgeUrl', 'nsmHubKey', 'nsmBrowserId', 'nsmBrowserLabel');
    if (stored.nsmBridgeUrl) this.url = stored.nsmBridgeUrl;
    this.key = stored.nsmHubKey ?? '';
    this.browserId = stored.nsmBrowserId ?? '';
    if (!this.browserId) {
      this.browserId = `brw_${Math.random().toString(36).slice(2, 8)}`;
      await localStore.set({ nsmBrowserId: this.browserId });
    }
    const brand = /Edg\//.test(navigator.userAgent) ? 'Edge' : /OPR\//.test(navigator.userAgent) ? 'Opera' : 'Chrome';
    this.browserLabel = stored.nsmBrowserLabel || `${brand} (${this.browserId.slice(-4)})`;
    this.pairing = (await sessionStore.get('nsmPairingCode')).nsmPairingCode ?? null;
  }

  /** For the popup, the side panel, the settings and the welcome page. */
  view() {
    const { health, detail, url, hubVersion, browserId, browserLabel } = this;
    return { health, detail, url, hubVersion, browserId, browserLabel, protocolVersion: PROTOCOL_VERSION, paired: Boolean(this.key), pairing: this.liveCode(), nativeHost: { used: Boolean(this.pipe?.native), problem: this.hostProblem } };
  }

  /** Something happened in the browser: a good moment to try without waiting for the end of the pause. */
  ensureConnected() {
    if (this.started) this.endPause();
    else this.start().catch(console.error);
  }

  /** Now, and with everything that was wrong before forgotten. */
  reconnect() {
    this.show('connecting');
    this.forgetHost();
    this.attempt.abort();
    this.endPause();
  }

  async setUrl(text: string) {
    const url = hubAddress(text).href;
    if (url === this.url && this.health === 'connected') return;
    await localStore.set({ nsmBridgeUrl: url });
    this.url = url;
    this.reconnect();
  }

  // ─── pairing ────────────────────────────────────────────────────────────────

  private liveCode = () => (this.pairing && this.pairing.expiresAt > Date.now() ? this.pairing : null);

  private async replaceCode() {
    this.pairing = { code: newPairingCode(), expiresAt: Date.now() + PAIRING_CODE_TTL_MS };
    // Not on disk: it is worth as much as the key while it lives. Lost with the worker at worst.
    await sessionStore.set({ nsmPairingCode: this.pairing }).catch(console.error);
  }

  async newCode() {
    await this.replaceCode();
    if (this.health !== 'connected') this.reconnect();
  }

  private async paired(key: string) {
    this.key = key;
    this.pairing = null;
    await sessionStore.remove('nsmPairingCode');
    await localStore.set({ nsmHubKey: key });
    await localStore.remove('nsmBridgeToken');
  }

  // ─── connection ─────────────────────────────────────────────────────────────

  private show(health: Health, detail = '') {
    this.health = health;
    this.detail = detail;
    this.deps.onHealth(health);
  }

  private async keepConnected(): Promise<never> {
    for (let failures = 0; ; ) {
      this.attempt = new AbortController();
      const { signal } = this.attempt;
      try {
        await this.connect(signal);
        failures = 0;
        if (!signal.aborted) this.show('no-hub', 'The connection to the hub ended.');
      } catch (err) {
        if (!signal.aborted) this.show(problemOf(err), messageOf(err));
        if (err instanceof LinkError && err.hubVersion) this.hubVersion = err.hubVersion;
      }
      if (signal.aborted) failures = 0;
      else await this.pause(Math.min(MAX_PAUSE_MS, 750 * 1.4 ** failures++));
    }
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.endPause = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  private forgetHost() {
    this.hostTried = false;
    this.hostProblem = '';
  }

  /** Chrome lets only a paired extension start the host, so pairing always takes the WebSocket. */
  private async open(address: URL, mode: 'pairing' | 'paired', signal: AbortSignal): Promise<HubPipe> {
    const native = mode === 'paired' && !this.hostTried && (await nativeAllowed());
    signal.throwIfAborted();
    if (native) {
      this.hostTried = true;
      try {
        const pipe = await openNative(signal);
        const port = Number(address.port) || 80;
        if (pipe.port === port) return pipe;
        // The agents use the hub of the settings: this host would take the browser away from them.
        pipe.close();
        this.hostProblem = `The native host uses port ${pipe.port}, and the settings say ${port}. Run setup --native-host again with NSM_PORT=${port}.`;
      } catch (err) {
        signal.throwIfAborted();
        this.hostProblem = messageOf(err);
      }
    }
    return openSocket(address, signal);
  }

  /** Ends when the connection does. The code goes first: the person has asked for it, and the hub may know it by now. */
  private async connect(signal: AbortSignal): Promise<void> {
    const address = hubAddress(this.url);
    if ((!this.key || this.keyRefused) && !this.liveCode()) await this.replaceCode();
    const code = this.liveCode()?.code;
    let refusal: unknown;
    for (const { mode, secret } of [{ mode: 'pairing', secret: code }, { mode: 'paired', secret: this.key }] as const) {
      if (!secret) continue;
      let pipe = await this.open(address, mode, signal);
      try {
        const who = { extensionVersion: chrome.runtime.getManifest().version, browserId: this.browserId, browserLabel: this.browserLabel };
        let listenId: string | null = null;
        if (!pipe.native) {
          // Another program may hold this connection from the time before the hub, and pass it on. The next one goes to the hub.
          ({ listenId } = (await meet(pipe, who, { mode, secret })).challenge);
          pipe.close();
          pipe = await openSocket(address, signal);
        }
        const { key, hubVersion } = await shakeHands(pipe, who, { mode, secret }, listenId, () => this.calls.ids);
        this.hubVersion = hubVersion;
        this.keyRefused = false;
        // The hub has the key by now. Without it here the browser has to be paired again after a restart, not now.
        const unsaved = mode === 'pairing' ? await this.paired(key).then(() => '', (err) => `The pairing holds until the browser restarts. ${messageOf(err)}`) : '';
        return await this.serve(pipe, unsaved);
      } catch (err) {
        const problem = problemOf(err);
        if (problem !== 'unpaired' && problem !== 'unauthorized') throw err;
        refusal = err;
        if (mode === 'paired') this.keyRefused = true;
        if (err instanceof LinkError && err.problem === 'code-used') await this.replaceCode();
      } finally {
        pipe.close();
      }
    }
    throw refusal;
  }

  private async serve(pipe: HubPipe, detail: string): Promise<void> {
    this.pipe = pipe;
    clearTimeout(this.graceTimer);
    this.show('connected', detail);
    this.calls.resend();
    try {
      for (let frame = await pipe.next(); frame !== null; frame = await pipe.next()) {
        const message = parseMessage(HubToExtension, frame);
        if (message) this.onMessage(message);
      }
    } finally {
      this.pipe = null;
      this.forgetHost();
      this.calls.dropFileRequests();
      this.graceTimer = setTimeout(() => this.calls.stopAll(), RECONNECT_GRACE_MS);
    }
  }

  private onMessage(message: HubToExtension) {
    if (message.type === 'PING') this.pipe?.send(JSON.stringify({ type: 'PONG' } satisfies ExtensionToHub));
    else if (message.type === 'TOOL_CALL') this.calls.start(message);
    else if (message.type === 'CANCEL_CALL') this.calls.cancel(message);
    else if (message.type === 'RESULT_ACK') this.calls.acknowledged(message.requestId);
    else if (message.type === 'FILES_RESPONSE') this.calls.onFiles(message);
    else if (message.type === 'RENAME_BROWSER') void this.calls.answer(message.requestId, () => this.rename(message.label));
    else if (message.type === 'SESSION_DISCONNECTED') this.deps.onAgentLeft(message.sessionId).catch(console.error);
  }

  private async rename(label: string) {
    const browserLabel = label.trim().slice(0, 60);
    await localStore.set({ nsmBrowserLabel: browserLabel });
    this.browserLabel = browserLabel;
    return { browserId: this.browserId, label: browserLabel };
  }
}
