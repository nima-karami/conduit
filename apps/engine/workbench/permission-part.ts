import {
  isPermissionOp,
  type PermissionOp,
} from '@conduit/workspace/contracts/machine-permissions';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { z } from 'zod';
import type { PermissionPort } from '../conduit-mcp/permissions/permission-port';
import { RpcFault } from '../transport/pipe';
import { allowed, type OwnerClient } from './config/config-part';
import { type ClientPart, parsed } from './part';

const operation = z.tuple([z.custom<PermissionOp>(isPermissionOp)]);
export function createPermissionPart(
  d: OwnerClient & { permissions: PermissionPort; emit(message: HostToWebview): void },
): ClientPart {
  const { who, permissions } = d;
  const stop = permissions.subscribe((event) => {
    // Desktop already gets activity through the session's own window.
    if (who === 'local' && event.type === 'mcp:activityRecorded') return;
    if (allowed(d)) d.emit(event);
  });
  return {
    post: () => null,
    call(name, args) {
      if (name !== 'permissions') return null;
      if (!allowed(d))
        throw new RpcFault('not_found', 'Only the owner of this machine can do that');
      return permissions.run(who === 'local' ? null : who.device, parsed(operation, args)[0]);
    },
    close: stop,
  };
}
