import { parseLspMessage } from '@conduit/workspace/lsp-protocol';
import { RpcFault } from '../transport/pipe';
import type { createLanguageServers } from './lsp/window-lsp';
import type { ClientPart } from './part';

/** Language servers, for one client. */
export function createLanguagesPart(
  window: ReturnType<ReturnType<typeof createLanguageServers>['open']>,
): ClientPart {
  return {
    post: () => null,
    call(name, args) {
      if (!name.startsWith('lsp:')) return null;
      const message = args.length === 1 ? parseLspMessage(args[0]) : null;
      // Access was asked about the name.
      if (message?.type !== name) throw new RpcFault('invalid', 'Invalid workbench arguments');
      return window.lsp(message);
    },
    close: window.close,
  };
}
