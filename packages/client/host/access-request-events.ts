import type { NetworkEvent } from '@conduit/protocol/network/directory';

type RequestEvent = Extract<NetworkEvent, { t: 'requests' | 'request-answered' }>;
let revision = 0;
const listeners = new Set<() => void>();
const answers = new Set<(event: Extract<RequestEvent, { t: 'request-answered' }>) => void>();

export function heardAccessRequest(event: RequestEvent) {
  revision++;
  for (const listener of listeners) listener();
  if (event.t === 'request-answered') for (const answer of answers) answer(event);
}
export const accessRequestRevision = () => revision;
export function subscribeAccessRequests(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function subscribeAccessAnswers(
  listener: (event: Extract<RequestEvent, { t: 'request-answered' }>) => void,
) {
  answers.add(listener);
  return () => {
    answers.delete(listener);
  };
}
