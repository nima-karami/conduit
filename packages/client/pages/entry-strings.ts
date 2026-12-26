import type { Account } from '@conduit/protocol/network/cloud-api';
import { CLOUD_UNREACHABLE } from '../host/cloud-strings';

export type Provider = Account['providers'][number];
const PROVIDERS: Record<Provider, string> = { github: 'GitHub', google: 'Google' };

export const providerName = (provider: Provider) => PROVIDERS[provider];

export const ENTRY_STR = {
  loading: 'Loading',
  retry: 'Try again',
  unreachable: CLOUD_UNREACHABLE,
  failed: 'That didn’t work.',
  passkeyRefused: 'That passkey isn’t for this account.',
  signIn: {
    title: 'Sign in to Conduit',
    provider: (provider: Provider) => `Continue with ${PROVIDERS[provider]}`,
    passkey: 'Use a passkey',
    passkeyFailed: 'That passkey didn’t work.',
    prove: (provider: Provider) =>
      `You already have an account. Continue with ${PROVIDERS[provider]} or your passkey to join the two.`,
    expired: 'That took too long.',
    providerFailed: 'Your account there couldn’t be read.',
    connectStale: 'Sign in again, then connect it.',
    connectTaken: 'That account already belongs to someone else.',
    alreadyLinked: 'Another account from there is already joined to yours. Use that one.',
  },
  continueAs: {
    add: (machine: string) => `Add ${machine} to your network?`,
    signIn: (machine: string) => `Sign in on ${machine}?`,
    as: (person: string) => `Continue as ${person}`,
    other: 'Use another account',
    expired: 'This sign-in has expired. Start again in Conduit.',
    owned: (machine: string) =>
      `${machine} is in someone else’s network. They have to remove it first.`,
    openTitle: 'Open Conduit?',
    open: 'Open Conduit',
    code: 'Code',
  },
  connect: {
    title: (machine: string) => `Connect ${machine}?`,
    system: { linux: 'Linux', darwin: 'macOS', win32: 'Windows' },
    sameNetwork: 'same network as you',
    from: (address: string) => `from ${address}`,
    code: 'Same code?',
    warning:
      'Only if you just started this. It will be able to run commands on your other machines.',
    connect: 'Connect',
    cancel: 'Cancel',
    connected: (machine: string) => `${machine} is connected`,
    cancelled: 'Nothing was connected',
    expired: 'This code has expired. Run the command again.',
    guesses: 'Too many wrong codes. Wait ten minutes.',
    open: 'Open Conduit',
  },
};
