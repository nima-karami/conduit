import { CLOUD_UNREACHABLE } from '../host/cloud-strings';
export const SIGN_IN_STR = {
  signIn: 'Sign in',
  cancel: 'Cancel',
  code: 'Code from the browser',
  codeShape: 'XXXX-XXXX',
  useCode: 'Use this code',
  wrongCode: 'That code isn’t right.',
  addPasskey: 'Add a passkey',
  dismiss: 'Dismiss',
  joined: (machine: string) => `${machine} is in your network`,
  problem(error: string): string {
    if (error === 'identity_storage') return 'Conduit can’t read the sign-in right now.';
    if (error === 'cloud_unreachable' || error === 'timeout') return CLOUD_UNREACHABLE;
    if (error === 'conflict')
      return 'This computer is in someone else’s network. They have to remove it first.';
    if (error === 'expired') return 'That took too long.';
    return 'That didn’t work.';
  },
};
