import type { RequestRecord } from '@conduit/workspace/conduit-mcp/request-types';

export const departureKey = (id: string) => `member-departure:${id}`;

export function isDepartureRequest(r: RequestRecord): boolean {
  return (
    r.source === 'scheduler' && r.session === null && r.contentKey.startsWith(departureKey(''))
  );
}
