import { isCloudOrigin } from '@conduit/protocol/network/cloud-caller';
import { libraryRoutes } from '@conduit/protocol/network/library';
import { digest, id } from '@conduit/protocol/network/result';
import * as z from 'zod';
import type { BrowserReview } from './machine';

const target = z.discriminatedUnion('action', [
  z.strictObject({ network: id, action: z.literal('approve'), id, digest }),
  libraryRoutes['POST erase'].body
    .omit({ assertion: true })
    .extend({ network: id, action: z.literal('erase') }),
]);
const prefix = '#library=';
export const returnKey = 'conduit.library.review';
export function reviewUrl(origin: string, review: BrowserReview) {
  if (!isCloudOrigin(origin)) throw Error('Cloud unavailable.');
  return `${origin}/${prefix}${encodeURIComponent(JSON.stringify(target.parse(review)))}`;
}
export function parseTarget(hash: string): BrowserReview | undefined {
  if (!hash.startsWith(prefix)) return;
  try {
    return target.parse(JSON.parse(decodeURIComponent(hash.slice(prefix.length))));
  } catch {
    return;
  }
}
