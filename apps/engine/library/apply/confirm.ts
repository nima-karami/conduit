import { randomUUID } from 'node:crypto';
import type { Principal } from '@conduit/protocol/network/access';
import type { Journal } from '../materializer';
import { fingerprint } from './plan';

// Composition derives both from the connection. It must never accept them from the payload.
export type Requester = Pick<Principal, 'person' | 'via'>;
export function createConfirmation(person: string) {
  let issued: { token: string; digest: string } | undefined;
  function check(who: Requester) {
    if (who.via !== 'client' || who.person !== person)
      throw Error('Only the machine owner can change settings here.');
  }
  function issue(who: Requester, plans: Journal[], purpose = 'preview') {
    check(who);
    issued = { token: randomUUID(), digest: JSON.stringify([purpose, plans.map(fingerprint)]) };
    return {
      token: issued.token,
      files: plans.flatMap((p) =>
        p.writes.map((w) => ({
          harness: w.harness,
          path: w.path,
          before: w.before?.text ?? null,
          after: w.after,
        })),
      ),
    };
  }
  function consume(who: Requester, token: string, plans: Journal[], purpose = 'preview') {
    check(who);
    const preview = issued;
    issued = undefined;
    if (
      !preview ||
      token !== preview.token ||
      preview.digest !== JSON.stringify([purpose, plans.map(fingerprint)])
    )
      throw Error('Preview changed. Review the files again.');
  }
  return {
    check,
    issue,
    consume,
    invalidate() {
      issued = undefined;
    },
  };
}
