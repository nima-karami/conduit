import { networkTransaction } from '@conduit/node-support/database';
import { MAIL_LIFETIME_MS } from '@conduit/protocol/network/tasks';
import { revision } from '../directory/snapshots';
import { check, routes } from '../identity/sessions';
import type { CloudContext, CloudModule } from '../module';
import { batchSchema, createMailbox, schema, serialHistory } from './mailbox';
export function createMailModule(
  ctx: CloudContext,
  canRoute: (from: string, to: string) => boolean,
): CloudModule {
  let mailbox: ReturnType<typeof createMailbox>;
  let access = 0;
  return {
    migrations: [
      { name: 'mail', sql: schema },
      { name: 'mail-batches', sql: batchSchema },
      { name: 'mail-serials', sql: serialHistory },
    ],
    register(app) {
      mailbox = createMailbox(ctx, canRoute);
      const route = routes(app, ctx);
      route('POST mail', ({ body, caller }) => {
        check(caller.device);
        mailbox.enqueue(caller.device, body);
        return {};
      });
      route('POST mail/batch', ({ body, caller }) => {
        check(caller.device);
        mailbox.enqueueBatch(caller.device, body);
        return {};
      });
      route('GET mail', ({ caller }) => {
        check(caller.device);
        return mailbox.list(caller.device);
      });
      route('GET mail/after/:id', ({ params, caller }) => {
        check(caller.device);
        return mailbox.list(caller.device, params.id);
      });
      route('GET mail/returned', ({ caller }) => {
        check(caller.device);
        return mailbox.returned(caller.device);
      });
      route('POST mail/ack', ({ body, caller }) => {
        const device = caller.device;
        check(device);
        const { removed, senders } = networkTransaction(ctx.db, () =>
          mailbox.acknowledge(device, body.ids, body.refused ?? []),
        );
        for (const sender of senders) ctx.notify(sender, { t: 'mail' });
        return { removed };
      });
      app.addHook('onResponse', async () => {
        const next = revision(ctx);
        if (next !== access) {
          mailbox.refresh();
          access = next;
        }
      });
    },
    tick(now) {
      ctx.db.prepare('DELETE FROM mail_serials WHERE until<=?').run(now);
      mailbox.refresh();
      ctx.db.prepare('DELETE FROM mail_batches WHERE expires<=?').run(now);
      ctx.db
        .prepare("DELETE FROM mail WHERE state IN ('removed','expired','acked') AND updated<=?")
        .run(now - MAIL_LIFETIME_MS);
      ctx.db
        .prepare("DELETE FROM mail WHERE state IN ('delivered','refused') AND expires<=?")
        .run(now);
    },
    async close() {},
  };
}
