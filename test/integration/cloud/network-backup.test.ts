import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createLibraryModule } from '../../../apps/cloud/library/module';
import { startCloud, startProductionCloud } from '../../../apps/cloud/main';
import { restoreBackup } from '../../../apps/cloud/operations/backup';
import { runGitBin } from '../../../packages/git/git-exec';
import { createFixture } from './network-fixture';

it('restores the same instant of SQLite, signing key, repository and pending payload', async () => {
  const f = await createFixture();
  const root = await mkdtemp(join(tmpdir(), 'backup-')),
    destination = join(root, 'snapshot'),
    data = join(root, 'restored');
  try {
    const id = randomUUID(),
      key = randomBytes(32),
      nonce = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', key, nonce);
    const encrypted = Buffer.concat([
      nonce,
      cipher.update('pending change'),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    const repo = join(f.ctx.libraryRoot, f.network);
    await mkdir(join(repo, 'pending'), { recursive: true });
    await writeFile(join(repo, 'pending', id), encrypted);
    expect(
      (await runGitBin('git', ['init', '--bare', '--initial-branch=main'], { cwd: repo })).ok,
    ).toBe(true);
    const blob = await runGitBin('git', ['--git-dir', repo, 'hash-object', '-w', '--stdin'], {
      cwd: repo,
      stdin: 'approved',
    });
    expect(blob.ok).toBe(true);
    f.ctx.db.exec('CREATE TABLE pending_test(id TEXT PRIMARY KEY,key BLOB)');
    f.ctx.db.prepare('INSERT INTO pending_test VALUES(?,?)').run(id, key);
    const keys = (await f.a.call('GET keys')).value;
    await f.backup(destination);
    await expect(f.backup(destination)).rejects.toThrow();
    f.ctx.db.exec('DELETE FROM pending_test');
    await rm(repo, { recursive: true });
    await restoreBackup(destination, data);
    await expect(restoreBackup(destination, data)).rejects.toThrow();
    const restored = await startCloud({ origin: f.origin, data, port: 0, providers: {} });
    try {
      const library = join(restored.ctx.libraryRoot, f.network);
      const row = restored.ctx.db.prepare('SELECT key FROM pending_test WHERE id=?').get(id);
      const raw = await readFile(join(library, 'pending', id));
      const reader = createDecipheriv(
        'aes-256-gcm',
        Buffer.from(row?.key as Uint8Array),
        raw.subarray(0, 12),
      );
      reader.setAuthTag(raw.subarray(-16));
      expect(Buffer.concat([reader.update(raw.subarray(12, -16)), reader.final()]).toString()).toBe(
        'pending change',
      );
      expect(
        (
          await runGitBin('git', ['--git-dir', library, 'cat-file', 'blob', blob.stdout.trim()], {
            cwd: library,
          })
        ).stdout,
      ).toBe('approved');
      expect(
        (await restored.app.inject({ url: '/v2/keys', headers: { host: 'cloud.test' } })).json()
          .value,
      ).toEqual(keys);
      expect((await stat(join(data, 'cloud.sqlite'))).mode & 0o077).toBe(0);
    } finally {
      await restored.close();
    }
  } finally {
    await f.close();
    await rm(root, { recursive: true });
  }
});

it('restores a pending Library change and reads its content through the production routes', async () => {
  const f = await createFixture({ modules: [createLibraryModule] });
  const root = await mkdtemp(join(tmpdir(), 'library-restore-'));
  const path = `library/${f.network}/changes`;
  const id = randomUUID();
  const files = [
    { kind: 'put', path: 'doc.md', previous: null, content: { text: 'backup proof' } },
  ];
  try {
    expect(
      await f.a.call(`POST ${path}`, { id, base: 0, reason: 'restore proof', files }),
    ).toMatchObject({ ok: true });
    const target = join(root, 'snapshot'),
      data = join(root, 'restored');
    await f.backup(target);
    await f.close();
    await restoreBackup(target, data);
    const server = await startProductionCloud({ data, origin: f.origin, port: 0, providers: {} });
    try {
      const token = secret(),
        device = randomUUID();
      server.ctx.db
        .prepare("INSERT INTO devices(id,kind,person,seen) VALUES(?,'client',?,?)")
        .run(device, f.a.id, Date.now());
      server.ctx.db
        .prepare('INSERT INTO sessions VALUES(?,?,?,?,0,NULL)')
        .run(hash(token), f.a.id, device, Date.now() + 60000);
      const res = await server.app.inject({
        url: `/v2/${path}/${id}`,
        headers: { host: new URL(f.origin).host, authorization: `Bearer ${token}` },
      });
      expect(res.json()).toMatchObject({ ok: true, value: { state: 'pending', files } });
    } finally {
      await server.close();
    }
  } finally {
    if (f.ctx.db.isOpen) await f.close();
    await rm(root, { recursive: true, force: true });
  }
});

import { DatabaseSync } from 'node:sqlite';
import { hash, secret } from '../../../apps/cloud/identity/sessions';

it.each(['current', 'missing', 'old'])(
  'replays later removals and invalidates all credentials on restore with a %s log',
  async (kind) => {
    const root = await mkdtemp(join(tmpdir(), 'restore-access-'));
    const removalLog = join(root, 'removals');
    const f = await createFixture({ removalLog });
    const { a, b, invite, network, ctx } = f;
    try {
      await invite(b, 'Member');
      const add = async (machine: string) =>
        (
          await a.call('PUT grants', {
            network,
            on: { kind: 'machine', id: machine },
            to: b.id,
            level: 'view',
            agentsToo: true,
          })
        ).value;
      const g = await add(a.machine);
      await invite(f.c, 'Member');
      const mid = randomUUID();
      ctx.db
        .prepare("INSERT INTO mail VALUES(?,?,?,?,?,?,?,'waiting',?)")
        .run(mid, a.machine, b.machine, 'serial', ctx.clock() + 60000, 1, 'x', ctx.clock());
      await add((await f.addDevice(a.id, 'keep')).machine);
      await a.call('POST challenges', { device: a.machine });
      const target = join(root, 'snapshot');
      await f.backup(target);
      ctx.db.prepare("UPDATE mail SET state='acked' WHERE id=?").run(mid);
      ctx.db.prepare('DELETE FROM members WHERE network=? AND person=?').run(network, f.c.id);
      await a.call(`DELETE grants/${g.id}`, {});
      await a.call(`DELETE devices/${a.device}`, {});
      const revision = Number(ctx.db.prepare('SELECT access FROM revisions').get()?.access);
      if (kind === 'old') await writeFile(join(root, 'old'), '');
      const data = join(root, 'restore');
      await restoreBackup(
        target,
        data,
        kind === 'missing' ? undefined : kind === 'old' ? join(root, 'old') : removalLog,
      );
      const db = new DatabaseSync(join(data, 'cloud.sqlite'));
      try {
        for (const t of ['sessions', 'joins', 'challenges', 'desktop', 'flows'])
          expect(db.prepare(`SELECT * FROM ${t}`).all()).toEqual([]);
        expect(db.prepare('SELECT access FROM revisions').get()?.access).toBeGreaterThan(revision);
        expect(
          db.prepare('SELECT * FROM devices WHERE id=? AND revoked=0').get(a.device),
        ).toBeUndefined();
        expect(db.prepare('SELECT * FROM mail WHERE id=?').get(mid)).toBeUndefined();
        if (kind === 'current')
          expect(
            db.prepare('SELECT * FROM members WHERE network=? AND person=?').get(network, f.c.id),
          ).toBeUndefined();
        expect(db.prepare('SELECT * FROM grants WHERE id=?').get(g.id)).toBeUndefined();
        expect(db.prepare('SELECT * FROM grants').all()).toHaveLength(kind === 'current' ? 1 : 0);
        if (kind !== 'current')
          expect(db.prepare('SELECT * FROM devices WHERE revoked=0').all()).toEqual([]);
      } finally {
        db.close();
      }
    } finally {
      await f.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);
it('keeps health, reads and heartbeat available but fences mutations while pinning a backup', async () => {
  const f = await createFixture();
  try {
    const target = join(f.data, '..', randomUUID());
    const pending = f.backup(target);
    const [health, read, hb, write] = await Promise.all([
      f.a.call('GET health'),
      f.a.call('GET account'),
      f.a.engine('POST heartbeat', {
        machine: { name: 'a', form: 'lite', version: '1', agents: [], remoteAccess: true },
        report: randomUUID(),
        last: true,
        sessions: [],
        connections: [],
      }),
      f.a.call('POST spaces', { network: f.network, name: 'late' }),
    ]);
    await pending;
    await rm(target, { recursive: true });
    expect([health.ok, read.ok, hb.ok, write.ok]).toEqual([true, true, true, false]);
  } finally {
    await f.close();
  }
});
it('ships a Cloud backup command in the release image', async () => {
  const source = await readFile('apps/cloud/deploy/build-image.mjs', 'utf8');
  expect(source).toContain('usr/bin/conduit-cloud');
});
it('waits for an in-flight write, caps active requests and restores the completed change', async () => {
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  let count = 0;
  const f = await createFixture({
    modules: [
      (ctx) => ({
        migrations: [],
        async close() {},
        register(app) {
          app.post('/write', async () => {
            if (++count === 128) entered.resolve();
            await release.promise;
            ctx.db.exec("UPDATE persons SET name='Updated' WHERE name='Alice'");
            return {};
          });
        },
      }),
    ],
  });
  const target = join(f.data, '..', randomUUID());
  // Two sources, as one may hold only half of the running requests.
  const requests = Array.from({ length: 128 }, (_, i) =>
    f.app
      .inject({
        method: 'POST',
        url: '/write',
        headers: { host: 'cloud.test', 'x-forwarded-for': `203.0.113.${i % 2}` },
      })
      .then((r) => r.statusCode),
  );
  try {
    await entered.promise;
    expect(f.app.server.maxConnections).toBe(2000);
    expect((await f.a.call('GET health')).error).toBe('limit');
    const backup = f.backup(target);
    release.resolve();
    expect(new Set(await Promise.all(requests))).toEqual(new Set([200]));
    await backup;
    const db = new DatabaseSync(join(target, 'cloud.sqlite'));
    try {
      expect(db.prepare('SELECT name FROM persons WHERE id=?').get(f.a.id)?.name).toBe('Updated');
    } finally {
      db.close();
    }
  } finally {
    release.resolve();
    await f.close();
    await rm(target, { recursive: true, force: true });
  }
});

import { erase } from '../../../apps/cloud/library/erase';
import { createVersionGit } from '../../../apps/cloud/library/git';
import { createStore } from '../../../apps/cloud/library/versions';

async function recovery(
  run: (
    f: Awaited<ReturnType<typeof createFixture>>,
    target: string,
    data: string,
    log: string,
  ) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), 'recovery-')),
    log = join(root, 'journal');
  const f = await createFixture({ removalLog: log, modules: [createLibraryModule] });
  try {
    await f.invite(f.b, 'Admin');
    await run(f, join(root, 'backup'), join(root, 'data'), log);
  } finally {
    await f.close();
    await rm(root, { recursive: true, force: true });
  }
}
const collection = (id: string, people: string[]) => ({
  id,
  name: id,
  paths: [`docs-${id}`],
  spaces: [],
  agentRoles: [],
  people: people.map((person) => ({ id: person, level: 'read' as const, agentsToo: true })),
});
it('restores owner, membership, role contents and placement from later decisions', () =>
  recovery(async ({ a, b, ctx, network, backup }, target, data, log) => {
    const { db } = ctx;
    const ownerRole = ctx.roleOf(a.id, network)?.id;
    const space = randomUUID(),
      role = randomUUID();
    db.prepare('INSERT INTO spaces VALUES(?,?,?,?)').run(space, network, a.id, 'test');
    db.prepare('INSERT INTO assigned VALUES(?,?,?)').run(a.machine, 'session', space);
    db.prepare('INSERT OR IGNORE INTO brought VALUES(?,?,?)').run(network, a.machine, a.id);
    const guest = db
      .prepare("SELECT * FROM roles WHERE network=? AND json_extract(value,'$.name')='Guest'")
      .get(network);
    db.prepare('INSERT INTO roles VALUES(?,?,?)').run(
      role,
      network,
      JSON.stringify({
        ...JSON.parse(String(guest?.value)),
        id: role,
        builtIn: false,
        name: 'before',
      }),
    );
    await backup(target);
    db.prepare("UPDATE roles SET value=json_set(value,'$.name','after') WHERE id=?").run(role);
    db.prepare('UPDATE members SET role=? WHERE network=? AND person=?').run(role, network, b.id);
    db.prepare('UPDATE networks SET owner=? WHERE id=?').run(b.id, network);
    db.exec('DELETE FROM assigned;DELETE FROM brought');
    await restoreBackup(target, data, log);
    const restored = new DatabaseSync(join(data, 'cloud.sqlite'));
    try {
      expect(restored.prepare('SELECT owner FROM networks WHERE id=?').get(network)?.owner).toBe(
        b.id,
      );
      expect(
        restored.prepare('SELECT role FROM members WHERE person=? AND network=?').get(b.id, network)
          ?.role,
      ).toBe(ownerRole);
      expect(
        restored
          .prepare("SELECT json_extract(value,'$.name') AS name FROM roles WHERE id=?")
          .get(role)?.name,
      ).toBe('after');
      for (const t of ['assigned', 'brought'])
        expect(restored.prepare(`SELECT * FROM ${t}`).all()).toEqual([]);
    } finally {
      restored.close();
    }
  }));
it('syncs changes before main commit, ignores rollback and bounds revision rows', () =>
  recovery(async ({ a, b, ctx, network, backup }, target, data, log) => {
    await backup(target);
    const journal = new DatabaseSync(log, { readOnly: true });
    try {
      const size = () => Number(journal.prepare('SELECT count(*) AS n FROM removal_log').get()?.n);
      for (let i = 0; i < 50; i++)
        ctx.db.prepare('UPDATE networks SET name=? WHERE id=?').run(String(i), network);
      const before = size();
      expect(journal.prepare("SELECT * FROM removal_log WHERE kind='revision'").all()).toHaveLength(
        1,
      );
      ctx.db.exec('BEGIN');
      try {
        ctx.db.prepare('UPDATE networks SET owner=? WHERE id=?').run(b.id, network);
        expect(size()).toBeGreaterThan(before);
      } finally {
        ctx.db.exec('ROLLBACK');
      }
      await restoreBackup(target, data, log);
      const restored = new DatabaseSync(join(data, 'cloud.sqlite'));
      try {
        expect(restored.prepare('SELECT owner FROM networks WHERE id=?').get(network)?.owner).toBe(
          a.id,
        );
        expect(restored.prepare('SELECT * FROM members WHERE network=?').all(network)).toHaveLength(
          2,
        );
      } finally {
        restored.close();
      }
    } finally {
      journal.close();
    }
  }));
it('suspends nonowners until confirmed by a freshly signed-in owner', () =>
  recovery(async ({ a, b, c, invite, ctx, network, backup, origin }, target, data) => {
    await invite(c, 'Member');
    await backup(target);
    ctx.db.prepare('DELETE FROM members WHERE person=? AND network=?').run(b.id, network);
    await restoreBackup(target, data);
    const server = await startCloud({ origin, data, port: 0, providers: {} });
    try {
      const { db } = server.ctx;
      function login(person: string, age = 0) {
        const device = randomUUID(),
          token = secret();
        db.prepare("INSERT INTO devices(id,kind,person,seen) VALUES(?,'client',?,?)").run(
          device,
          person,
          Date.now(),
        );
        db.prepare('INSERT INTO sessions VALUES(?,?,?,?,0,?)').run(
          hash(token),
          person,
          device,
          Date.now() + 60000,
          Date.now() - age,
        );
        return async (people?: string[], dismiss?: string) =>
          (
            await server.app.inject({
              url: dismiss
                ? `/v2/networks/${network}/${dismiss === 'leave' ? 'leave' : `people/${dismiss}`}`
                : people
                  ? `/v2/networks/${network}/confirm-members`
                  : '/v2/memberships/suspended',
              method: dismiss ? (dismiss === 'leave' ? 'POST' : 'DELETE') : people ? 'POST' : 'GET',
              headers: { host: 'cloud.test', authorization: `Bearer ${token}` },
              payload: people ? { people } : undefined,
            })
          ).json();
      }
      expect(server.ctx.members(network)).toEqual([a.id]);
      const owner = login(a.id),
        member = login(b.id);
      expect((await member()).value).toEqual([
        expect.objectContaining({ owner: a.id, person: b.id, network }),
      ]);
      expect((await owner()).value).toHaveLength(2);
      for (const call of [member, login(a.id, 300001)])
        expect((await call([b.id])).error).toBe('no_access');
      expect((await owner([b.id, randomUUID()])).ok).toBe(false);
      expect(server.ctx.members(network)).toEqual([a.id]);
      expect((await owner([c.id])).ok).toBe(true);
      expect(server.ctx.members(network)).toContain(c.id);
      expect((await owner()).value).toHaveLength(1);
      expect((await login(c.id)(undefined, b.id)).ok).toBe(false);
      expect((await member(undefined, 'leave')).ok).toBe(true);
      expect((await owner()).value).toHaveLength(0);
      db.prepare(
        'INSERT INTO suspended_members SELECT network,?,role FROM members WHERE network=? AND person=?',
      ).run(b.id, network, c.id);
      expect((await owner(undefined, b.id)).ok).toBe(true);
      expect((await owner()).value).toHaveLength(0);
    } finally {
      await server.close();
    }
  }));
it(
  'replays Library erasures through history and prunes the old Git blob',
  () =>
    recovery(async ({ a, ctx, network, backup }, target, data, log) => {
      const git = await createVersionGit(join(ctx.libraryRoot, network)),
        db = createStore(ctx, network);
      const path = 'private.md';
      const commit = await git.commit(
        undefined,
        new Map([[path, { path, kind: 'doc', size: 6, oid: '' }]]),
        new Map([[path, Buffer.from('secret')]]),
        1,
      );
      const oid = (await git.tree(commit)).get(path)?.oid;
      await git.publish(commit, false);
      db.save('version', 1, {
        n: 1,
        parent: 0,
        commit,
        note: 'initial',
        approvedBy: a.id,
        author: { kind: 'person', id: a.id },
        at: Date.now(),
      });
      await backup(target);
      await erase(
        {
          git,
          db,
          network,
          ctx: { ...ctx, verifyPasskey: async () => ({ ok: true, value: undefined }) },
          caller: { kind: 'client', person: a.id, device: a.device },
        },
        path,
        [path],
        {},
      );
      await restoreBackup(target, data, log);
      const restored = new DatabaseSync(join(data, 'cloud.sqlite'));
      try {
        const cwd = join(data, 'library', network);
        const head = createStore({ db: restored }, network).current();
        expect((await (await createVersionGit(cwd)).tree(head?.commit)).has(path)).toBe(false);
        expect(
          (await runGitBin('git', ['--git-dir', cwd, 'cat-file', '-e', String(oid)], { cwd })).code,
        ).toBe(1);
      } finally {
        restored.close();
      }
    }),
  30000,
);

it('prunes decisions before the oldest retained backup and keeps later reductions', () =>
  recovery(async ({ a, b, network, ctx, backup, forget, data: live }, target, data, log) => {
    const grant = async (level: string) =>
      a.call('PUT grants', {
        network,
        on: { kind: 'machine', id: a.machine },
        to: b.id,
        level,
        agentsToo: false,
      });
    await backup(target);
    expect((await grant('control')).ok).toBe(true);
    const next = `${target}-second`;
    await backup(next);
    expect((await grant('view')).ok).toBe(true);
    await backup(`${target}-third`);
    const stop = await listenForBackup(live, backup, forget);
    try {
      await requestBackup(live, target, 'forget');
    } finally {
      stop();
    }
    const journal = new DatabaseSync(log, { readOnly: true });
    try {
      expect(journal.prepare("SELECT * FROM removal_log WHERE kind='marker'").all()).toHaveLength(
        2,
      );
      expect(
        journal
          .prepare(
            "SELECT * FROM removal_log WHERE kind='decision' AND seq<(SELECT min(seq) FROM removal_log WHERE kind='marker')",
          )
          .all(),
      ).toHaveLength(0);
    } finally {
      journal.close();
    }
    await restoreBackup(next, data, log);
    const db = new DatabaseSync(join(data, 'cloud.sqlite'));
    try {
      expect(db.prepare('SELECT level FROM grants WHERE network=?').get(network)?.level).toBe(
        'view',
      );
      expect(ctx.members(network)).toHaveLength(2);
    } finally {
      db.close();
    }
  }));

import { copyFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { networkTransaction } from '@conduit/node-support/database';
import { listenForBackup, requestBackup } from '../../../apps/cloud/operations/control';

for (const outcome of ['commit', 'failed commit', 'rollback']) {
  it(`syncs one recovery batch and reconciles a crash after ${outcome}`, () =>
    recovery(async (f, target, _data, log) => {
      const {
        ctx: { db },
        network,
        b,
      } = f;
      await f.backup(target);
      const reader = new DatabaseSync(log);
      const crash = `${log}-crash`;
      const pending = () => reader.prepare("SELECT * FROM removal_log WHERE kind='pending'").all();
      try {
        db.exec('BEGIN IMMEDIATE');
        db.prepare('DELETE FROM members WHERE network=? AND person=?').run(network, b.id);
        db.exec('UPDATE revisions SET access=access+1');
        expect(pending()).toHaveLength(0);
        if (outcome === 'failed commit') {
          db.exec("PRAGMA defer_foreign_keys=ON; INSERT INTO homes VALUES('missing-person',NULL)");
          expect(() => db.exec('COMMIT')).toThrow(/constraint/);
          expect(pending().length).toBeGreaterThan(0);
          db.exec('ROLLBACK');
        } else if (outcome === 'rollback') db.exec('ROLLBACK');
        else {
          db.exec('COMMIT');
          expect(pending().length).toBeGreaterThan(0);
        }
        db.prepare('VACUUM INTO ?').run(`${crash}-main`);
        copyFileSync(log, crash);
      } finally {
        if (db.isTransaction) db.exec('ROLLBACK');
        reader.close();
      }
      await f.app.close();
      copyFileSync(`${crash}-main`, join(f.data, 'cloud.sqlite'));
      const restarted = await startCloud({
        origin: f.origin,
        data: f.data,
        port: 0,
        providers: {},
        removalLog: crash,
      });
      const logDb = new DatabaseSync(crash);
      try {
        expect(logDb.prepare("SELECT * FROM removal_log WHERE kind='pending'").all()).toHaveLength(
          0,
        );
        expect(
          !!logDb
            .prepare(
              "SELECT * FROM removal_log WHERE kind='decision' AND json_extract(item,'$[0]')='members_DELETE'",
            )
            .get(),
        ).toBe(outcome === 'commit');
      } finally {
        logDb.close();
        await restarted.close();
      }
    }));
}
it('aborts the main commit on a failed batch write', () =>
  recovery(async ({ backup, ctx, network, b }, target, _data, log) => {
    await backup(target);
    const lock = new DatabaseSync(log);
    let completed = false;
    try {
      lock.exec('BEGIN IMMEDIATE');
      expect(() =>
        networkTransaction(ctx.db, () => {
          ctx.db.prepare('DELETE FROM members WHERE network=? AND person=?').run(network, b.id);
          completed = true;
        }),
      ).toThrow();
      expect(completed).toBe(true);
      expect(ctx.members(network)).toContain(b.id);
    } finally {
      lock.close();
    }
  }));
it('retries settlement after the recovery log unlocks', () =>
  recovery(async ({ backup, ctx, network, b }, target, _data, log) => {
    await backup(target);
    const lock = new DatabaseSync(log);
    try {
      ctx.db.prepare('DELETE FROM members WHERE network=? AND person=?').run(network, b.id);
      lock.exec('BEGIN IMMEDIATE');
      await delay(10);
      lock.exec('ROLLBACK');
      await expect
        .poll(() => lock.prepare("SELECT * FROM removal_log WHERE kind='pending'").all(), {
          timeout: 3000,
        })
        .toHaveLength(0);
    } finally {
      lock.close();
    }
  }));
it('drops an interrupted snapshot marker on restart', () =>
  recovery(async (f, target, _data, log) => {
    await f.backup(target);
    await f.app.close();
    const db = new DatabaseSync(log);
    db.exec("INSERT INTO removal_log(kind,item) VALUES('preparing','interrupted')");
    db.close();
    const server = await startCloud({
      origin: f.origin,
      data: f.data,
      port: 0,
      providers: {},
      removalLog: log,
    });
    await server.close();
    const check = new DatabaseSync(log);
    try {
      expect(check.prepare("SELECT * FROM removal_log WHERE kind='preparing'").all()).toHaveLength(
        0,
      );
    } finally {
      check.close();
    }
  }));

import { copyFile } from 'node:fs/promises';
import { createPerson } from '../../../apps/cloud/identity/accounts';

it('keeps a network handed to a new account and gives its former owner a home', () =>
  recovery(async ({ ctx, a, network, backup }, target, data, log) => {
    const { db } = ctx;
    await backup(target);
    const owner = createPerson(ctx, { name: 'Dora', email: 'dora@example.org' });
    db.prepare("INSERT INTO providers VALUES('github','new-person',?)").run(owner);
    db.prepare(
      "INSERT INTO members SELECT network,?,id FROM roles WHERE network=? AND json_extract(value,'$.name')='Owner'",
    ).run(owner, network);
    db.prepare('UPDATE networks SET owner=? WHERE id=?').run(owner, network);
    await restoreBackup(target, data, log);
    const restored = new DatabaseSync(join(data, 'cloud.sqlite'));
    try {
      expect(restored.prepare('SELECT owner FROM networks WHERE id=?').get(network)?.owner).toBe(
        owner,
      );
      expect(
        restored.prepare('SELECT person FROM providers WHERE subject=?').get('new-person')?.person,
      ).toBe(owner);
      expect(
        restored
          .prepare('SELECT person FROM members WHERE person=? AND network=?')
          .get(owner, network)?.person,
      ).toBe(owner);
      expect(
        restored
          .prepare('SELECT n.owner FROM homes h JOIN networks n ON h.network=n.id WHERE h.person=?')
          .get(a.id)?.owner,
      ).toBe(a.id);
    } finally {
      restored.close();
    }
  }));
it('removes a deleted Library from both SQLite and disk during restore', () =>
  recovery(async ({ ctx, network, backup }, target, data, log) => {
    const dir = join(ctx.libraryRoot, network, 'pending');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'blob'), 'pending');
    ctx.db.prepare("INSERT INTO library_records VALUES(?,'deleted','mark','false')").run(network);
    await backup(target);
    ctx.db.prepare('DELETE FROM networks WHERE id=?').run(network);
    await restoreBackup(target, data, log);
    const restored = new DatabaseSync(join(data, 'cloud.sqlite'));
    try {
      expect(
        restored.prepare('SELECT * FROM library_records WHERE network=?').all(network),
      ).toHaveLength(0);
      await expect(stat(join(data, 'library', network))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      restored.close();
    }
  }));
it('invalidates markers on startup with an older recovery log', () =>
  recovery(async (f, target, data, log) => {
    const { a, b, network, backup, ctx } = f;
    await backup(target);
    const old = `${log}-old`;
    await copyFile(log, old);
    ctx.db.prepare('DELETE FROM members WHERE person=? AND network=?').run(b.id, network);
    await f.app.close();
    const restarted = await startCloud({
      origin: f.origin,
      data: f.data,
      port: 0,
      providers: {},
      removalLog: old,
    });
    await restarted.close();
    await restoreBackup(target, data, old);
    const db = new DatabaseSync(join(data, 'cloud.sqlite'));
    try {
      expect(db.prepare('SELECT person FROM members WHERE network=?').all(network)).toEqual([
        { person: a.id },
      ]);
    } finally {
      db.close();
    }
  }));
it('applies unresolved removals, skips additions and advances past the journal revision', () =>
  recovery(async ({ network, b, c, backup, ctx }, target, data, log) => {
    await backup(target);
    const role = ctx.db
      .prepare('SELECT role FROM members WHERE network=? AND person=?')
      .get(network, b.id)?.role;
    const journal = new DatabaseSync(log);
    const high = 4000000000000000;
    try {
      const put = journal.prepare(
        "INSERT INTO removal_log(kind,item,person) VALUES('pending',?,?)",
      );
      put.run(JSON.stringify(['members_DELETE', network, b.id]), randomUUID());
      put.run(JSON.stringify(['members_INSERT', network, c.id, role]), randomUUID());
      journal.prepare("UPDATE removal_log SET item=? WHERE kind='revision'").run(String(high));
    } finally {
      journal.close();
    }
    expect(await restoreBackup(target, data, log)).toEqual({ applied: 1, skipped: 1 });
    const db = new DatabaseSync(join(data, 'cloud.sqlite'));
    try {
      expect(
        db
          .prepare('SELECT person FROM members WHERE network=? AND person IN (?,?)')
          .all(network, b.id, c.id),
      ).toEqual([]);
      expect(db.prepare('SELECT access FROM revisions').get()?.access).toBeGreaterThan(high);
    } finally {
      db.close();
    }
    const restarted = await startCloud({
      origin: 'https://cloud.test',
      data,
      port: 0,
      providers: {},
      removalLog: log,
    });
    await restarted.close();
    expect(await restoreBackup(target, `${data}-again`, log)).toEqual({ applied: 1, skipped: 1 });
  }));
it('keeps the last owner and suspends others for a legacy handover with no identity', () =>
  recovery(async ({ a, b, network, backup }, target, data, log) => {
    await backup(target);
    const journal = new DatabaseSync(log);
    try {
      journal
        .prepare("INSERT INTO removal_log(kind,item) VALUES('decision',?)")
        .run(JSON.stringify(['networks_owner', network, randomUUID()]));
    } finally {
      journal.close();
    }
    await restoreBackup(target, data, log);
    const db = new DatabaseSync(join(data, 'cloud.sqlite'));
    try {
      expect(db.prepare('SELECT owner FROM networks WHERE id=?').get(network)?.owner).toBe(a.id);
      expect(
        db.prepare('SELECT person FROM suspended_members WHERE network=?').get(network)?.person,
      ).toBe(b.id);
    } finally {
      db.close();
    }
  }));

it(
  'protects the owner across pending, unresolved and committed membership and role records',
  () =>
    recovery(async ({ ctx, a, b, network, backup }, target, data, log) => {
      const role = (person: string) =>
        ctx.db.prepare('SELECT role FROM members WHERE network=? AND person=?').get(network, person)
          ?.role;
      const owner = role(a.id),
        admin = role(b.id);
      await backup(target);
      let n = 0;
      const restore = async (kind: string, ...rows: unknown[][]) => {
        const journal = new DatabaseSync(log);
        try {
          journal.exec("DELETE FROM removal_log WHERE kind IN ('decision','unresolved','pending')");
          for (const row of rows)
            journal
              .prepare('INSERT INTO removal_log(kind,item) VALUES(?,?)')
              .run(kind, JSON.stringify(row));
        } finally {
          journal.close();
        }
        const out = data + n++;
        await restoreBackup(target, out, log);
        const db = new DatabaseSync(join(out, 'cloud.sqlite'));
        try {
          expect(db.prepare('SELECT owner FROM networks WHERE id=?').get(network)?.owner).toBe(
            a.id,
          );
          expect(
            db.prepare('SELECT role FROM members WHERE network=? AND person=?').get(network, a.id)
              ?.role,
          ).toBe(owner);
          expect(
            db
              .prepare('SELECT * FROM suspended_members WHERE network=? AND person=?')
              .get(network, a.id),
          ).toBeUndefined();
          return db
            .prepare('SELECT person,role FROM suspended_members WHERE network=?')
            .all(network);
        } finally {
          db.close();
        }
      };
      expect(
        await restore(
          'decision',
          ['networks_owner', network, randomUUID()],
          ['members_DELETE', network, b.id],
        ),
      ).toEqual([]);
      await restore(
        'decision',
        ['networks_owner', network, randomUUID()],
        ['members_UPDATE', network, a.id, admin],
      );
      for (const kind of ['pending', 'unresolved', 'decision']) {
        await restore(kind, ['members_DELETE', network, a.id], ['roles_DELETE', owner]);
        await restore(
          kind,
          ['members_INSERT', network, a.id, randomUUID()],
          ['members_UPDATE', network, a.id, randomUUID()],
        );
        if (kind === 'decision') continue;
        const expected = [{ person: b.id, role: admin }];
        expect(await restore(kind, ['roles_UPDATE', admin, network, '{}'])).toEqual(expected);
        expect(await restore(kind, ['members_UPDATE', network, b.id, owner])).toEqual(expected);
        expect(await restore(kind, ['networks_owner', network, b.id])).toEqual(expected);
        expect(
          await restore(
            kind,
            ['members_UPDATE', network, b.id, owner],
            ['members_UPDATE', network, a.id, admin],
            ['networks_owner', network, b.id],
          ),
        ).toEqual(expected);
        await restore(kind, ['roles_UPDATE', owner, network, '{}']);
      }
      expect(
        await restore(
          'decision',
          ['members_UPDATE', network, a.id, admin],
          [
            'networks_owner',
            network,
            randomUUID(),
            { name: 'New', email: b.email, picture: null, providers: [], role: owner },
          ],
        ),
      ).toEqual([{ person: b.id, role: admin }]);
    }),
  60000,
);

it('erases handover identity bytes when the last backup needing them is forgotten', () =>
  recovery(async ({ ctx, b, network, backup, forget }, target, _data, log) => {
    await backup(target);
    await backup(`${target}-next`);
    ctx.db.prepare('UPDATE networks SET owner=? WHERE id=?').run(b.id, network);
    await Promise.resolve();
    forget(target);
    expect((await readFile(log)).includes(b.email)).toBe(true);
    forget(`${target}-next`);
    expect((await readFile(log)).includes(b.email)).toBe(false);
    ctx.db.prepare('UPDATE networks SET owner=? WHERE id=?').run(b.id, network);
    await Promise.resolve();
    expect((await readFile(log)).includes(b.email)).toBe(false);
  }));
it('removes Library and space access and records suspended departures', () =>
  recovery(async ({ ctx, a, b, network, net, invite, c }) => {
    await invite(c, 'Guest');
    const store = createStore(ctx, network);
    const id = randomUUID();
    store.save('collection', id, {
      id,
      name: 'Private',
      paths: [],
      spaces: [],
      agentRoles: [],
      people: [b, c].map((p) => ({ id: p.id, level: 'read' as const, agentsToo: false })),
    });
    for (const person of [b, c]) {
      ctx.db
        .prepare("INSERT INTO spaces VALUES(?,?,?,'Mine')")
        .run(randomUUID(), network, person.id);
      ctx.db
        .prepare('INSERT INTO suspended_members SELECT * FROM members WHERE network=? AND person=?')
        .run(network, person.id);
      ctx.db.prepare('DELETE FROM members WHERE network=? AND person=?').run(network, person.id);
    }
    expect((await b.call(`POST ${net}/leave`)).ok).toBe(true);
    expect((await a.call(`DELETE ${net}/people/${c.id}`)).ok).toBe(true);
    expect(store.get('collection', id)?.people).toEqual([]);
    expect(ctx.db.prepare('SELECT * FROM spaces WHERE network=?').all(network)).toEqual([]);
    const events = (await a.call(`GET ${net}/activity`)).value;
    for (const [what, person] of [
      ['left', b.id],
      ['removed', c.id],
    ])
      expect(events).toContainEqual(expect.objectContaining({ what, person }));
  }));

type Restored = { spaces: string[]; agentRoles: string[]; people: { id: string }[] };
async function restoredCollections(target: string, out: string, log?: string) {
  await restoreBackup(target, out, log);
  const db = new DatabaseSync(join(out, 'cloud.sqlite'));
  try {
    return new Map(
      db
        .prepare("SELECT key,data FROM library_records WHERE category='collection'")
        .all()
        .map((row) => [String(row.key), JSON.parse(String(row.data)) as Restored]),
    );
  } finally {
    db.close();
  }
}

it('replays who may read Library collections from later decisions', () =>
  recovery(async ({ a, b, c, invite, network, net, backup }, target, data, log) => {
    await invite(c, 'Guest');
    const put = async (id: string, people: string[]) => {
      const value = collection(id, people);
      expect((await a.call(`PUT library/${network}/collections/${id}`, value)).ok).toBe(true);
    };
    const [narrowed, deleted, added, left] = [1, 2, 3, 4].map(() => randomUUID());
    await put(narrowed, [b.id]);
    await put(deleted, [b.id]);
    await put(left, [b.id, c.id]);
    await backup(target);
    await put(narrowed, []);
    expect((await a.call(`DELETE library/${network}/collections/${deleted}`, {})).ok).toBe(true);
    await put(added, [b.id]);
    expect((await a.call(`DELETE ${net}/people/${c.id}`)).ok).toBe(true);
    const restored = await restoredCollections(target, data, log);
    expect(restored.get(narrowed)?.people).toEqual([]);
    expect(restored.has(deleted)).toBe(false);
    expect(restored.get(added)?.people.map((p) => p.id)).toEqual([b.id]);
    expect(restored.get(left)?.people.map((p) => p.id)).toEqual([b.id]);
    // Without the journal nothing says what was taken away later, so only the owner reads.
    const offline = await restoredCollections(target, `${data}-offline`);
    for (const value of offline.values()) expect(value.people).toEqual([]);
    expect(offline.size).toBe(3);
  }));

it('shares a Library collection with nobody when its change never settled', () =>
  recovery(async ({ a, b, network, backup }, target, data, log) => {
    const id = randomUUID();
    const value = collection(id, [b.id]);
    expect((await a.call(`PUT library/${network}/collections/${id}`, value)).ok).toBe(true);
    await backup(target);
    const later = { ...value, name: 'Later' };
    let n = 0;
    for (const kind of ['pending', 'unresolved'])
      for (const event of ['collections_INSERT', 'collections_UPDATE']) {
        const journal = new DatabaseSync(log);
        try {
          journal.exec("DELETE FROM removal_log WHERE kind IN ('decision','unresolved','pending')");
          journal
            .prepare('INSERT INTO removal_log(kind,item) VALUES(?,?)')
            .run(kind, JSON.stringify([event, network, id, JSON.stringify(later)]));
        } finally {
          journal.close();
        }
        const restored = await restoredCollections(target, data + n++, log);
        expect(restored.get(id)).toMatchObject({ people: [], spaces: [], agentRoles: [] });
      }
  }));

it('does not bring back the Library collections of a deleted network', () =>
  recovery(async ({ a, b, network, net, backup }, target, data, log) => {
    const id = randomUUID();
    const value = collection(id, [b.id]);
    expect((await a.call(`PUT library/${network}/collections/${id}`, value)).ok).toBe(true);
    await backup(target);
    const owned = (await a.call('GET account')).value.owned as { id: string; name: string }[];
    const name = owned.find((n) => n.id === network)?.name;
    expect((await a.call(`DELETE ${net}`, { name })).ok).toBe(true);
    expect((await restoredCollections(target, data, log)).size).toBe(0);
  }));

it('repairs a missing owner membership with or without the journal', () =>
  recovery(async ({ a, network, backup }, target, data, log) => {
    await backup(target);
    const snapshot = new DatabaseSync(join(target, 'cloud.sqlite'));
    snapshot.function('network_clock', () => Date.now());
    try {
      snapshot.prepare('DELETE FROM members WHERE network=? AND person=?').run(network, a.id);
    } finally {
      snapshot.close();
    }
    for (const journal of [log, undefined]) {
      const out = journal ? data : `${data}-offline`;
      await restoreBackup(target, out, journal);
      const db = new DatabaseSync(join(out, 'cloud.sqlite'));
      try {
        expect(
          db
            .prepare(
              "SELECT json_extract(value,'$.name') AS name FROM members m JOIN roles r ON r.id=m.role WHERE m.network=? AND person=?",
            )
            .get(network, a.id)?.name,
        ).toBe('Owner');
      } finally {
        db.close();
      }
    }
  }));

it('suspends a former owner as Admin after a failed and then successful handover', () =>
  recovery(async ({ a, b, c, ctx, network, backup }, target, data, log) => {
    const role = ctx.roleOf(a.id, network)?.id;
    await backup(target);
    const journal = new DatabaseSync(log);
    try {
      const write = journal.prepare("INSERT INTO removal_log(kind,item) VALUES('decision',?)");
      write.run(JSON.stringify(['networks_owner', network, randomUUID()]));
      write.run(JSON.stringify(['members_DELETE', network, b.id]));
      write.run(JSON.stringify(['members_INSERT', network, c.id, role]));
      write.run(JSON.stringify(['networks_owner', network, c.id]));
    } finally {
      journal.close();
    }
    await restoreBackup(target, data, log);
    const db = new DatabaseSync(join(data, 'cloud.sqlite'));
    try {
      expect(db.prepare('SELECT person FROM members WHERE network=?').all(network)).toEqual([
        { person: c.id },
      ]);
      expect(
        db
          .prepare(
            "SELECT person,json_extract(value,'$.name') AS name FROM suspended_members m JOIN roles r ON r.id=m.role WHERE m.network=?",
          )
          .all(network),
      ).toEqual([{ person: a.id, name: 'Admin' }]);
    } finally {
      db.close();
    }
  }));

it('settles pending handover identity before forgetting the only backup', () =>
  recovery(async ({ ctx, b, network, backup, forget }, target, _data, log) => {
    await backup(target);
    ctx.db.prepare('UPDATE networks SET owner=? WHERE id=?').run(b.id, network);
    forget(target);
    expect((await readFile(log)).includes(b.email)).toBe(false);
  }));

it('replays a suspended role replacement before deleting the old role', () =>
  recovery(async ({ a, b, net, network, ctx, backup }, target, data, log) => {
    const role = (
      await a.call(`POST ${net}/roles`, {
        name: 'Review',
        permissions: ['library.propose'],
        maxLevel: 'view',
      })
    ).value;
    const guest = ctx.db
      .prepare("SELECT id FROM roles WHERE network=? AND json_extract(value,'$.name')='Guest'")
      .get(network)?.id;
    ctx.db.prepare('INSERT INTO suspended_members VALUES(?,?,?)').run(network, b.id, role.id);
    ctx.db.prepare('DELETE FROM members WHERE network=? AND person=?').run(network, b.id);
    await backup(target);
    expect((await a.call(`DELETE ${net}/roles/${role.id}`, { replacement: guest })).ok).toBe(true);
    await restoreBackup(target, data, log);
    const restored = new DatabaseSync(join(data, 'cloud.sqlite'));
    try {
      expect(
        restored
          .prepare('SELECT role FROM suspended_members WHERE network=? AND person=?')
          .get(network, b.id)?.role,
      ).toBe(guest);
      expect(
        restored.prepare('SELECT 1 FROM members WHERE network=? AND person=?').get(network, b.id),
      ).toBeUndefined();
    } finally {
      restored.close();
    }
  }));
