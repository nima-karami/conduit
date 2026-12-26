import type { DesktopRequest } from '@conduit/workspace/contracts/desktop-network';
import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron';

export async function confirmAccountAction(
  op: 'start',
  persistent: boolean,
  show: (options: MessageBoxOptions) => Promise<MessageBoxReturnValue>,
): Promise<DesktopRequest | null> {
  if (persistent) return { op };
  const { response } = await show({
    type: 'info',
    message: 'Sign in for this session?',
    detail:
      'No secure keyring is available. You’ll need to sign in again the next time you start Conduit.',
    buttons: ['Sign in', 'Cancel'],
    cancelId: 1,
  });
  return response === 0 ? { op } : null;
}
