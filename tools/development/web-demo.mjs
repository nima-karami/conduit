/** The demo network behind `npm run dev:web`, built from the e2e helpers. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const shell = {
  id: 'shell',
  label: 'Shell',
  command: 'bash',
  args: ['-i'],
  icon: 'terminal',
  color: 'green',
  cwdStrategy: 'workspaceFolder',
};

const files = {
  'README.md': '# Checkout service\n\nTakes a cart, charges it, sends the receipt.\n',
  'src/checkout.ts': `export type Item = { name: string; price: number; count: number };

export function total(items: Item[]) {
  return items.reduce((sum, item) => sum + item.price * item.count, 0);
}
`,
  'src/receipt.ts': `import { type Item, total } from './checkout';

export const receipt = (items: Item[]) => \`Paid \${total(items).toFixed(2)}\`;
`,
};

function project(dir) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=Demo', '-c', 'user.email=demo@example.test', ...args], {
      cwd: dir,
      env: { PATH: process.env.PATH, HOME: dir },
    });
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', 'Start the checkout service');
  writeFileSync(join(dir, 'src/receipt.ts'), `${files['src/receipt.ts']}// TODO: currency\n`);
}

export async function seed({ origin, engineDir, front }) {
  // Imported late: they read the environment as they load.
  const { profileDir } = await import('../../test/e2e/harness.mjs');
  const { isolatedHome } = await import('../../test/e2e/helpers/conduit-mcp-helpers.mjs');
  const { startServer } = await import('../../test/e2e/helpers/net-helpers.mjs');
  const { peopleCloud } = await import('../../test/e2e/helpers/people-cloud.mjs');
  const { enrollTestPasskey } = await import(
    '../../test/integration/engine/live-network-passkey.ts'
  );

  const dir = profileDir('dev-web');
  const engines = [];
  let cloud;
  async function close() {
    try {
      for (const engine of engines) await engine.stop();
      await cloud?.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  let owner;
  const signIn = async () => cloud.signIn((await cloud.person('Owner')).id);
  const signedIn = async (cookie) => {
    if (!cookie) return false;
    const response = await fetch(`${origin}/v2/account`, { headers: { cookie, origin } });
    return (await response.json()).ok;
  };

  async function api(cookie, method, route, body) {
    const response = await fetch(`${origin}/v2/${route}`, {
      method,
      headers: { cookie, origin, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const answer = await response.json();
    assert(answer.ok, `${method} ${route}: ${answer.error}`);
    return answer.value;
  }

  try {
    cloud = await peopleCloud(dir, null, 'github', false, undefined, front);
    owner = await cloud.person('Owner');
    const cookie = cloud.signIn(owner.id);
    const call = (method, route, body) => api(cookie, method, route, body);

    async function machine(label, name, sessions) {
      const { env } = isolatedHome(join(dir, label));
      writeFileSync(join(env.HOME, '.bashrc'), "PS1='\\W $ '\n");
      const engine = await startServer(label, {
        engineDirectory: engineDir,
        serverEnv: {
          ...env,
          SHELL: '/bin/bash',
          CONDUIT_CLOUD_ORIGIN: origin,
          CONDUIT_E2E: '1',
        },
        configure({ userData }) {
          chmodSync(userData, 0o700);
          return { agents: [shell], env: {}, onlyAgents: true };
        },
      });
      engines.push(engine);
      assert((await engine.c2.call('machine.change', { set: 'name', to: name })).ok);
      const { code } = (await engine.c2.call('network.join', { origin })).value;
      const { machine: id } = await call('POST', `join/${encodeURIComponent(code)}/connect`, {});
      const started = [];
      for (const [title, folder] of sessions) {
        const home = join(engine.work, folder);
        project(home);
        const { sessionId } = await engine.c2.call('sessions.create', {
          agentId: shell.id,
          home,
          name: title,
        });
        engine.c2.notify('term.resize', { sessionId, cols: 100, rows: 30 });
        assert((await engine.c2.call('sessions.start', { sessionId })).ok, `start ${title}`);
        started.push(sessionId);
      }
      return { id, sessions: started };
    }

    const desktop = await machine('studio', 'Studio desktop', [
      ['Checkout flow', 'checkout-service'],
      ['Release notes', 'release-notes'],
    ]);
    const server = await machine('builder', 'Build server', [
      ['Payment tests', 'payment-tests'],
      ['Nightly build', 'nightly-build'],
    ]);

    const roles = await call('GET', `networks/${owner.network}/roles`);
    const role = roles.find((r) => r.name === 'Member').id;
    const invite = (shares, email = null) =>
      call('POST', `networks/${owner.network}/invites`, { role, email, shares });
    const view = (id) => ({ on: { kind: 'machine', id }, level: 'view', agentsToo: false });
    for (const [name, shares] of [
      ['Sam', [view(server.id)]],
      ['Priya', [view(desktop.id)]],
    ]) {
      const person = await cloud.person(name);
      const { url } = await invite(shares);
      const token = new URL(url).pathname.split('/').pop();
      await api(cloud.signIn(person.id), 'POST', `invites/${token}/answer`, { accept: true });
    }
    await invite([], 'jordan@example.test');

    const space = (name) => call('POST', 'spaces', { name, network: owner.network });
    const place = (spaceId, machine, session) =>
      call('PUT', `spaces/${spaceId}/sessions`, {
        machine: machine.id,
        session,
        in: true,
        people: [],
      });
    const review = await space('Checkout review');
    await place(review.id, desktop, desktop.sessions[0]);
    await place(review.id, server, server.sessions[0]);
    await space('Release 2.0');

    const library = `library/${owner.network}`;
    const key = await enrollTestPasskey(origin, cookie);
    const documents = [
      ['notes/release-checklist.md', '# Release checklist\n\n1. Run the gate.\n2. Tag.\n'],
      ['notes/payments.md', '# Payments\n\nRetries are safe: every charge has an id.\n'],
      [
        'skills/review-a-change/SKILL.md',
        '---\nname: review-a-change\ndescription: Read a diff against its plan.\n---\n\nRead the plan first.\n',
      ],
    ];
    const change = await call('POST', `${library}/changes`, {
      id: randomUUID(),
      base: 0,
      reason: 'Start the Library',
      files: documents.map(([path, text]) => ({
        kind: 'put',
        path,
        previous: null,
        content: { text },
      })),
    });
    const { options } = await call('POST', `${library}/changes/${change.id}/approve-options`, {});
    await call('POST', `${library}/changes/${change.id}/approve`, {
      assertion: key.assertion(options),
    });
    return { close, signedIn, signIn };
  } catch (error) {
    await close();
    throw error;
  }
}
