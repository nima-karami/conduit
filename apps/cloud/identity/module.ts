import { decodeJwt } from 'jose';
import type { CloudContext, CloudModule, Lifecycle } from '../module';
import { registerAccount } from './account';
import { type Mailer, schema } from './accounts';
import { registerDesktop } from './desktop';
import { createDevices, revoke, type Signer } from './devices';
import { registerJoin } from './join';
import { registerPasskeys } from './passkeys';
import { type Providers, providers } from './providers';
export function createIdentityModule(
  ctx: CloudContext,
  options: {
    origin: string;
    providers: Providers;
    mailer?: Mailer;
    signer: Signer;
    emit: (event: Lifecycle) => void;
  },
): CloudModule {
  const { origin, signer, mailer } = options;
  const devices = createDevices(ctx, origin, signer);
  return {
    migrations: [
      { name: 'identity', sql: schema },
      {
        name: 'challenge-source',
        sql: 'ALTER TABLE challenges ADD COLUMN source TEXT; CREATE INDEX challenge_source ON challenges(device,source,expires);',
      },
      {
        name: 'join-address',
        sql: 'ALTER TABLE joins ADD COLUMN address TEXT; DELETE FROM joins;',
      },
      {
        name: 'machine-facts',
        sql: 'ALTER TABLE devices ADD COLUMN added INTEGER; ALTER TABLE devices ADD COLUMN icon TEXT; ALTER TABLE devices ADD COLUMN capacity TEXT;',
      },
    ],
    register(app) {
      providers(app, ctx, options);
      registerPasskeys(app, ctx, origin, mailer);
      registerAccount(app, ctx, options.emit);
      devices.register(app);
      registerJoin(app, ctx, devices, origin);
      registerDesktop(app, ctx, devices, origin);
    },
    tick(now) {
      const { db } = ctx;
      for (const { device, person } of db
        .prepare('SELECT device,person FROM sessions WHERE browser=1 AND expires<=?')
        .all(now)) {
        revoke(ctx, String(person), String(device));
      }
      for (const row of db.prepare('SELECT id,certificate FROM devices WHERE revoked=1').all()) {
        if (!row.certificate || Number(decodeJwt(String(row.certificate)).exp) <= now)
          db.prepare('DELETE FROM devices WHERE id=?').run(row.id);
      }
      for (const table of ['sessions', 'flows', 'joins', 'desktop', 'challenges'])
        db.prepare(`DELETE FROM ${table} WHERE expires<=?`).run(now);
    },
    async close() {},
  };
}
