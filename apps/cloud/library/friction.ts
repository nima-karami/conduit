import type { Actor, libraryRoutes } from '@conduit/protocol/network/library';
import { hasSecret } from '@conduit/protocol/network/library-policy';
import type { z } from 'zod';
import { type createStore, refuseUnless } from './versions';

type Input = z.infer<(typeof libraryRoutes)['POST friction']['body']>;
type Resolution = z.infer<(typeof libraryRoutes)['PATCH friction/:id']['body']>;
export function createFriction(
  db: ReturnType<typeof createStore>,
  clock: () => number,
  canRead: (id: string) => boolean,
) {
  function add({ session, ...input }: Input, by: Actor) {
    refuseUnless(
      ![input.what, input.project, input.causes].some((text) => text && hasSecret(text)),
    );
    const existing = db.get('friction', input.id);
    if (existing) {
      refuseUnless(
        existing.what === input.what &&
          existing.causes === input.causes &&
          existing.project === input.project &&
          JSON.stringify(existing.by) === JSON.stringify(by),
        'conflict',
      );
      return {};
    }
    db.atomic(() => {
      if (db.frictionCount() >= 1000) {
        const oldest = db
          .list('friction')
          .reverse()
          .filter((e) => e.handled)
          .sort((a, b) => a.at - b.at)[0];
        refuseUnless(oldest, 'limit');
        db.remove('friction', oldest.id);
      }
      db.save('friction', input.id, { ...input, by, at: clock(), handled: false });
    });
    return {};
  }
  function mark(id: string, { handled, change }: Resolution) {
    const entry = db.get('friction', id);
    refuseUnless(entry && (!entry.change || canRead(entry.change)), 'not_found');
    refuseUnless(handled || !change);
    db.save('friction', id, { ...entry, handled, change });
    return {};
  }
  return {
    add,
    mark,
    list(before?: string, handled?: boolean) {
      const all = db
        .list('friction')
        .filter((e) => !e.change || canRead(e.change))
        .sort((a, b) => b.at - a.at);
      const start = before ? all.findIndex((e) => e.id === before) + 1 : 0;
      refuseUnless(!before || start > 0);
      const page = all.slice(start).filter((e) => handled === undefined || e.handled === handled);
      return { entries: page.slice(0, 100), more: page.length > 100 };
    },
  };
}
