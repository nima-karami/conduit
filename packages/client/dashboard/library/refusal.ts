import { ChannelClosed } from '@conduit/protocol/network/channel';
import type { NetworkErrorCode } from '@conduit/protocol/network/result';
import type { PasskeyError } from '../../shell/passkey';

const words: Partial<Record<PasskeyError, string>> = {
  signed_out: 'You are signed out.',
  no_access: 'Access denied.',
  not_found: 'No longer available.',
  cloud_unreachable: 'Offline',
  machine_offline: 'Offline',
  remote_off: 'Remote access is off.',
  machine_needs_update: 'Update Conduit on that machine.',
  timeout: 'No answer. Try again.',
  expired: 'That took too long. Try again.',
  stale: 'Review the updated change.',
  conflict: 'This has changed. Look at it again.',
  limit: 'Library size limit reached.',
  unsupported: 'Open Library in a browser.',
};
export const inWords = (error: PasskeyError) => words[error] ?? 'That didn’t work. Try again.';

/** The Cloud's answer to a call it didn't carry out. */
export class Refusal extends Error {
  constructor(
    readonly code: NetworkErrorCode,
    message = inWords(code),
  ) {
    super(message);
  }
}
/** The Cloud may have done it all the same. */
export const unanswered = (e: unknown) =>
  e instanceof Refusal && (e.code === 'cloud_unreachable' || e.code === 'timeout');
/** Another machine answers with a code only. This computer's own answers are words already. */
export const wordsOf = (e: unknown) =>
  e instanceof ChannelClosed
    ? inWords(e.code ?? 'machine_offline')
    : e instanceof Error
      ? e.message
      : 'Try again.';
/** What was loaded before isn't this person's to see any more. */
export const shutOut = (e: unknown) =>
  e instanceof Refusal &&
  (e.code === 'no_access' || e.code === 'signed_out' || e.code === 'not_found');
