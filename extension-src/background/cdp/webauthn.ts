import type { ToolArgs } from '../../../protocol/tools/index.ts';
import type { CdpSession } from './session.ts';

interface Authenticator {
  authenticatorId: string;
  protocol: string;
  transport: string;
  hasResidentKey: boolean;
  hasUserVerification: boolean;
}

/** A virtual passkey device per tab. */
export class WebAuthn {
  private readonly session: CdpSession;
  private readonly webAuthnAuthenticators = new Map<number, Authenticator>();

  constructor(session: CdpSession) {
    this.session = session;
    session.held.register('virtual authenticator', this.webAuthnAuthenticators);
  }

  async configureWebAuthn(tabId: number, args: Partial<ToolArgs<'configure_webauthn'>> = {}) {
    await this.session.ensureAttached(tabId);
    const action = args.action || (args.enabled === false ? 'disable' : 'enable');
    const existing = this.webAuthnAuthenticators.get(tabId);

    if (action === 'disable') {
      if (existing?.authenticatorId) {
        await this.session.sendCommand(tabId, 'WebAuthn.removeVirtualAuthenticator', {
          authenticatorId: existing.authenticatorId,
        }).catch(() => {});
      }
      await this.session.sendCommand(tabId, 'WebAuthn.disable', {}).catch(() => {});
      this.webAuthnAuthenticators.delete(tabId);
      return { status: 'webauthn_disabled', tabId };
    }

    if (action === 'list_credentials') {
      if (!existing?.authenticatorId) throw new Error('No active virtual authenticator on this tab');
      const creds = await this.session.sendCommand<{ credentials?: unknown[] }>(tabId, 'WebAuthn.getCredentials', {
        authenticatorId: existing.authenticatorId,
      });
      return { tabId, authenticatorId: existing.authenticatorId, credentials: creds?.credentials || [] };
    }

    if (action === 'clear_credentials') {
      if (!existing?.authenticatorId) throw new Error('No active virtual authenticator on this tab');
      await this.session.sendCommand(tabId, 'WebAuthn.clearCredentials', {
        authenticatorId: existing.authenticatorId,
      });
      return { tabId, authenticatorId: existing.authenticatorId, cleared: true };
    }

    if (action === 'set_user_verified') {
      if (!existing?.authenticatorId) throw new Error('No active virtual authenticator on this tab');
      await this.session.sendCommand(tabId, 'WebAuthn.setUserVerified', {
        authenticatorId: existing.authenticatorId,
        isUserVerified: args.isUserVerified !== false,
      });
      return { tabId, authenticatorId: existing.authenticatorId, isUserVerified: args.isUserVerified !== false };
    }

    if (action === 'add_credential') {
      if (!existing?.authenticatorId) throw new Error('No active virtual authenticator on this tab. Call action="enable" first.');
      if (!args.credential || typeof args.credential !== 'object') {
        throw new Error('credential object ({ credentialId, isResidentCredential, rpId, privateKey, signCount, userHandle? }) is required for add_credential');
      }
      await this.session.sendCommand(tabId, 'WebAuthn.addCredential', {
        authenticatorId: existing.authenticatorId,
        credential: args.credential,
      });
      return { status: 'credential_added', tabId, authenticatorId: existing.authenticatorId };
    }

    if (action !== 'enable') {
      throw new Error(`Unknown configure_webauthn action: ${action}`);
    }

    // From here on the tab uses no real passkeys, so only with a device to use instead.
    await this.session.sendCommand(tabId, 'WebAuthn.enable', { enableUI: false });
    if (existing?.authenticatorId) {
      await this.session.sendCommand(tabId, 'WebAuthn.removeVirtualAuthenticator', {
        authenticatorId: existing.authenticatorId,
      }).catch(() => {});
    }

    const protocol = args.protocol === 'u2f' ? 'u2f' : 'ctap2';
    const transport =
      args.transport && ['internal', 'usb', 'nfc', 'ble', 'hybrid'].includes(args.transport)
        ? args.transport
        : 'internal';
    const hasResidentKey = protocol === 'u2f' ? false : args.hasResidentKey !== false;
    const hasUserVerification = protocol === 'u2f' ? false : args.hasUserVerification !== false;

    const added = await this.session.sendCommand<{ authenticatorId: string }>(tabId, 'WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol,
        transport,
        hasResidentKey,
        hasUserVerification,
        isUserVerified: args.isUserVerified !== false,
        automaticPresenceSimulation: args.automaticPresenceSimulation !== false,
      },
    }).catch(async (err: unknown) => {
      this.webAuthnAuthenticators.delete(tabId);
      await this.session.undo(tabId, 'WebAuthn.disable');
      throw err;
    });

    const record = {
      authenticatorId: added.authenticatorId,
      protocol,
      transport,
      hasResidentKey,
      hasUserVerification,
    };
    this.webAuthnAuthenticators.set(tabId, record);
    return { status: 'webauthn_enabled', tabId, ...record };
  }
}
