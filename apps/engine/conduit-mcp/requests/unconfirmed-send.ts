import type { RequestRecord } from '@conduit/workspace/conduit-mcp/request-types';

/** A timed message Conduit was typing when it stopped. */
export interface UnconfirmedSend {
  id: string;
  sessionId: string;
  name: string;
  message: string;
}

export const SEND_AGAIN = 'Send again';
export const unconfirmedKey = (id: string) => `timed-message:${id}`;

export const isUnconfirmedSend = (r: RequestRecord): boolean =>
  r.source === 'scheduler' && r.contentKey.startsWith(unconfirmedKey(''));
