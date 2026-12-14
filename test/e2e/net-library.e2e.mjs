import { rejects } from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { until } from './conduit-mcp-helpers.mjs';
import { assert, finishScenario, makeLog, phase, REPO } from './harness.mjs';
import { callTool, linkView, networkState, startAgent, startServerPair } from './net-helpers.mjs';
import { assignProfileCas } from './permissions-policy-helpers.mjs';

const log = makeLog('net-library');

async function run() {
  const pair = await startServerPair({
    serverEnv: {
      CONDUIT_SSH_PATH: process.execPath,
      CONDUIT_E2E_SSH_ARGS_PREFIX: JSON.stringify([
        join(REPO, 'test', 'e2e', 'fixtures', 'fake-ssh.cjs'),
      ]),
    },
  });
  const { a, b } = pair;
  try {
    const aId = (await networkState(a)).machineId;
    const bId = (await networkState(b)).machineId;
    const root = join(a.work, 'source');
    mkdirSync(root);
    const skill =
      '---\nname: Branch guide\ndescription: How to review changes\n---\nReview the branch.';
    writeFileSync(join(root, 'SKILL.md'), skill);
    writeFileSync(join(root, 'notes.md'), 'Fixture release notes.');
    writeFileSync(join(root, '.env'), 'fixture-only');
    const outside = join(a.work, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'private.md'), 'outside the collection');
    symlinkSync(outside, join(root, 'shortcut'), process.platform === 'win32' ? 'junction' : 'dir');

    phase('Link B and share a collection with Lead');
    const added = await a.c2.call('link.sshAdd', {
      ssh: {
        target: 'fake',
        node: process.execPath,
        mainJs: join(REPO, 'out', 'server', 'main.js'),
        userData: b.userData,
      },
    });
    assert(added?.ok && added.machineId === bId, JSON.stringify(added));
    assert(
      await until(async () => (await linkView(b.c2, aId))?.state === 'up', 30_000),
      'B never linked to A',
    );
    const source = await a.c2.call('library.checkSource', { absPath: root });
    assert(source?.verdict === 'ok' && source.kind === 'folder', JSON.stringify(source));
    const initial = await a.c2.call('library.get');
    await rejects(
      a.c2.call('library.save', {
        next: { ...initial.config, collections: [null] },
      }),
      /Expected Library config/,
    );
    const collectionId = 'c-00000001';
    const saved = await a.c2.call('library.save', {
      next: {
        rev: initial.config.rev,
        collections: [
          {
            id: collectionId,
            name: 'Team',
            sources: [{ id: 's-00000001', name: 'docs', kind: 'folder', path: root, exclude: [] }],
          },
        ],
        roleCollections: { lead: [collectionId] },
      },
    });
    assert(saved?.ok, JSON.stringify(saved));
    assert(
      await until(
        async () => (await a.c2.call('library.get')).sources['s-00000001']?.state === 'ok',
        15_000,
      ),
      'source never indexed',
    );
    const preview = await a.c2.call('library.preview', {
      collectionId,
      sourceId: 's-00000001',
      rel: '',
    });
    assert(
      preview.ok && preview.value.some((entry) => entry.rel === 'SKILL.md'),
      JSON.stringify(preview),
    );
    const agent = await startAgent(b);
    assert(
      await until(async () => {
        const view = await linkView(a.c2, bId);
        return view?.snapshot?.sessions.some((row) => row.sessionId === agent.sessionId);
      }, 15_000),
      'A never received the B session snapshot',
    );

    const parent = 'Team/docs';
    const skillPath = `${parent}/SKILL.md`;
    phase('B cannot read as the default Worker');
    const unassigned = await callTool(b, agent, 'read_library', { path: skillPath });
    assert(unassigned.error?.code === 'not_found', JSON.stringify(unassigned));

    phase('Assign B to Lead, then browse, search, and read through MCP');
    const peerAssignment = await assignProfileCas(a.c2, { kind: 'peer', machineId: bId }, 'lead');
    assert(peerAssignment.reply?.result?.ok === true, JSON.stringify(peerAssignment));
    const browse = await callTool(b, agent, 'browse_library', { path: parent });
    assert(
      browse.entries?.some((entry) => entry.path === skillPath),
      JSON.stringify(browse),
    );
    const search = await callTool(b, agent, 'search_library', { query: 'review changes' });
    assert(
      search.hits?.some((entry) => entry.path === skillPath),
      JSON.stringify(search),
    );
    const read = await callTool(b, agent, 'read_library', { path: skillPath });
    assert(read.text?.includes('Review the branch.'), JSON.stringify(read));

    phase('Refusals hide excluded and outside paths and are recorded on A');
    for (const path of ['.env', 'shortcut/private.md', '../outside/private.md']) {
      const refusal = await callTool(b, agent, 'read_library', { path: `${parent}/${path}` });
      assert(refusal.error?.code === 'not_found', JSON.stringify(refusal));
    }
    const activity = join(a.userData, 'conduit-mcp', 'activity');
    assert(
      await until(() => {
        if (!existsSync(activity)) return false;
        const activityRows = readdirSync(activity)
          .filter((file) => file.endsWith('.jsonl'))
          .flatMap((file) =>
            readFileSync(join(activity, file), 'utf8')
              .trim()
              .split('\n')
              .filter(Boolean)
              .map((line) => JSON.parse(line)),
          );
        const privatePaths = [a.work, a.userData].map((directory) =>
          JSON.stringify(directory).slice(1, -1),
        );
        assert(
          activityRows.every((row) =>
            privatePaths.every((directory) => !JSON.stringify(row).includes(directory)),
          ),
          'a workspace or user-data path reached Activity',
        );
        const rows = activityRows.filter(
          (row) => row.principal.machineId === bId && row.action.startsWith('library.'),
        );
        const answered = ['browse', 'search', 'read'].every((op) =>
          rows.some((row) => row.action === `library.${op}` && row.outcome === 'ok'),
        );
        const refused = ['never_served', 'symlink_out', 'traversal'].every((reason) =>
          rows.some(
            (row) =>
              row.action === 'library.read' &&
              row.summary === `not_found: ${reason}` &&
              row.outcome === 'refused',
          ),
        );
        return answered && refused;
      }, 10_000),
      'A did not record Library Activity',
    );

    const localAgent = await startAgent(a);
    const localAssignment = await assignProfileCas(
      a.c2,
      { kind: 'session', sessionId: localAgent.sessionId },
      'lead',
      { claimSessions: true },
    );
    assert(localAssignment.reply?.result?.ok === true, JSON.stringify(localAssignment));
    const localRead = await callTool(a, localAgent, 'read_library', { path: skillPath });
    assert(localRead.text?.includes('Review the branch.'), JSON.stringify(localRead));

    phase('Removing the collection from the role revokes the next read');
    const current = await a.c2.call('library.get');
    const revoked = await a.c2.call('library.save', {
      next: { ...current.config, roleCollections: { lead: [] } },
    });
    assert(revoked?.ok, JSON.stringify(revoked));
    const denied = await callTool(b, agent, 'read_library', { path: skillPath });
    assert(denied.error?.code === 'not_found', JSON.stringify(denied));

    phase('A disconnects the link and B reports the controller is unreachable');
    await a.c2.call('machines.disconnect', { machine: bId });
    assert(
      await until(async () => {
        const view = await linkView(b.c2, aId);
        return view && view.state !== 'up' && view.state !== 'degraded';
      }, 15_000),
      'B still sees a live link to A',
    );
    const down = await callTool(b, agent, 'read_library', { path: skillPath });
    assert(down.error?.code === 'unreachable', JSON.stringify(down));
  } catch (error) {
    for (const server of [a, b]) {
      const file = join(server.userData, 'server.log');
      if (existsSync(file))
        log(`${server.label} server.log tail:\n`, readFileSync(file, 'utf8').slice(-8000));
    }
    throw error;
  } finally {
    await pair.stopAll();
  }
}

let code = 0;
try {
  await run();
  log('PASS ✓');
} catch (error) {
  code = error?.name === 'AssertionError' ? 1 : 2;
  log('FAIL ✗', error?.stack || error?.message || String(error));
}
await finishScenario(code);
