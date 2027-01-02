import type { Account } from '@conduit/protocol/network/cloud-api';
import { type Provider, providerName } from './entry-strings';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Null while it is in use. */
export function lastUsed(at: number, now = Date.now()): string | null {
  const ago = now - at;
  if (ago < 5 * 60_000) return null;
  if (ago < HOUR) return `${Math.floor(ago / 60_000)} min`;
  if (ago < DAY) return `${Math.floor(ago / HOUR)} h`;
  if (ago < 2 * DAY) return 'Yesterday';
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** When each passkey was added: the day, and the time where another of that name was added the same day. */
export function passkeysAdded(passkeys: Account['passkeys']): ReadonlyMap<string, string> {
  // Zero is a key the Cloud has no date for, not 1970.
  const day = (at: number) =>
    at
      ? new Date(at).toLocaleDateString(undefined, {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        })
      : '';
  return new Map(
    passkeys.map(({ id, name, addedAt }) => {
      const twin = passkeys.some(
        (other) => other.id !== id && other.name === name && day(other.addedAt) === day(addedAt),
      );
      return [
        id,
        twin && addedAt
          ? `${day(addedAt)}, ${new Date(addedAt).toLocaleTimeString()}`
          : day(addedAt),
      ];
    }),
  );
}

export const ACCOUNT_STR = {
  title: 'Account',
  signOut: 'Sign out',
  cancel: 'Cancel',
  devices: 'Devices',
  signOutDevice: (device: string) => `Sign out ${device}`,
  signOutDeviceTitle: (device: string) => `Sign out ${device}?`,
  signOutDeviceEffect: 'It loses access to your network at once.',
  signIn: 'Sign in with',
  provider: providerName,
  connected: 'Connected',
  notConnected: 'Not connected',
  connect: 'Connect',
  connectProvider: (provider: Provider) => `Connect ${providerName(provider)}`,
  addPasskey: 'Add passkey',
  hasPasskey: 'This device already has a passkey for your account.',
  removePasskey: (passkey: string, added?: string) =>
    added ? `Remove passkey ${passkey}, ${added}` : `Remove passkey ${passkey}`,
  removePasskeyTitle: (passkey: string) => `Remove the passkey ${passkey}?`,
  remove: 'Remove',
  againTitle: 'Sign in again?',
  again: 'Sign in',
  deleteAccount: 'Delete account',
  deleteTitle: 'Delete your account?',
  deleteEffect: (networks: readonly string[]) =>
    `${new Intl.ListFormat('en').format(networks)} and ${networks.length > 1 ? 'their Libraries' : 'its Library'} are deleted. Agents keep running on your machines.`,
  deleteAlone: 'Agents keep running on your machines.',
  handOver: (networks: readonly string[]) =>
    `Others are in ${new Intl.ListFormat('en').format(networks)}. Hand over or delete ${networks.length > 1 ? 'them' : 'it'} first.`,
  delete: 'Delete',
  inBrowser: 'Your passkey works only in a browser. Delete your account there.',
  signOutTitle: 'Sign out?',
  libraryLost: 'Library changes that aren’t in the Cloud yet will be lost.',
  alsoRemove: (computer: string) => `Also remove ${computer} from your network`,
};
