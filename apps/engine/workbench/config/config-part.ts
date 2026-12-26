import type { AccessCheck, Principal } from '@conduit/protocol/network/access';
import { type ConfigOp, isConfigOp } from '@conduit/workspace/contracts/machine-config';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { z } from 'zod';
import { RpcFault } from '../../transport/pipe';
import { type ClientPart, parsed } from '../part';
import type { createConfigService } from './config-service';
import type { LinksReplacedFile } from './links-replaced';

const operation = z.tuple([z.custom<ConfigOp>(isConfigOp)]);
const which = z.tuple([z.string().max(200).nullable()]);

export interface OwnerClient {
  access: Pick<AccessCheck, 'decide'> | null;
  machine(): string | null;
  who: Principal | 'local';
}
export function allowed(d: OwnerClient): boolean {
  const { who } = d;
  if (who === 'local') return true;
  const id = d.machine();
  if (who.via !== 'client' || !id || !d.access) return false;
  return d.access.decide(who, 'machine.settings', { kind: 'machine', id }).ok;
}

/**
 * This machine's settings, for its owner's own clients. Never for an agent, not even the owner's: access lets those
 * change some machine settings, and these would let one lift its own limits.
 */
export function createConfigPart(
  d: OwnerClient & {
    config: ReturnType<typeof createConfigService>;
    links: LinksReplacedFile;
    /** The person signed in on this computer, or null. */
    person(): Promise<string | null>;
    emit(message: HostToWebview): void;
  },
): ClientPart {
  const { who } = d;
  const by = { id: who === 'local' ? null : who.device };
  const stop = d.config.onChanged((revs) => {
    if (allowed(d)) d.emit({ type: 'config:changed', revs });
  });

  function run(name: string, args: unknown[]) {
    switch (name) {
      case 'config':
        return d.config.run(by, parsed(operation, args)[0]);
      case 'linksReplaced.get':
        parsed(z.tuple([]), args);
        return d.person().then(d.links.get);
      default: {
        const [id] = parsed(which, args);
        return d.person().then((person) => d.links.dismiss(id, person));
      }
    }
  }
  return {
    post: () => null,
    call(name, args) {
      if (!['config', 'linksReplaced.get', 'linksReplaced.dismiss'].includes(name)) return null;
      if (!allowed(d))
        throw new RpcFault('not_found', 'Only the owner of this machine can do that');
      return Promise.resolve(run(name, args));
    },
    close: stop,
  };
}
