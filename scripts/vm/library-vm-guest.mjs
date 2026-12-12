import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { C2 } from './c2-peer.mjs';

const [action, userData, mainJs, version, controllerId, iface] = process.argv.slice(2);
const scratch = import.meta.dirname;
const savedAgents = join(scratch, 'saved-agents.json');
const sessionFile = join(scratch, 'session.json');
const agentsFile = join(userData, 'agents.json');
const agentId = 'library-vm-check';
const recordsDir = join(scratch, 'records');
const parent = 'Team/docs';
const skillPath = `${parent}/SKILL.md`;

async function poll(check, message, timeout = 15_000) {
  const deadline = performance.now() + timeout;
  do {
    const found = await check();
    if (found) return found;
    await delay(100);
  } while (performance.now() < deadline);
  throw new Error(message);
}

async function connect() {
  const { instanceNames } = await import(join(dirname(mainJs), 'instance-names.js'));
  const { serverEndpoint } = instanceNames(userData, process.platform, tmpdir());
  const peer = await C2.open(serverEndpoint);
  try {
    await peer.call('hello', {
      appVersion: version,
      generation: 1,
      auth: readFileSync(join(userData, 'server-secret'), 'utf8').trim(),
    });
    return peer;
  } catch (error) {
    peer.close();
    throw error;
  }
}

function records(sessionId, kind) {
  const file = join(recordsDir, `${sessionId}.jsonl`);
  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .slice(0, -1)
        .map((line) => JSON.parse(line))
        .filter((row) => row.kind === kind)
    : [];
}

async function startAgent(c2) {
  const { sessionId } = await c2.call('sessions.create', { agentId, home: scratch });
  writeFileSync(sessionFile, JSON.stringify({ sessionId }));
  c2.notify('term.resize', { sessionId, cols: 100, rows: 30 });
  const started = await c2.call('sessions.start', { sessionId });
  assert(started.ok, JSON.stringify(started));
  writeFileSync(sessionFile, JSON.stringify({ sessionId, generation: started.generation }));
  await poll(
    () => records(sessionId, 'READY').some((row) => row.tools.includes('read_library')),
    'Guest agent did not advertise read_library',
  );
  return { sessionId };
}

async function callTool(c2, tool, args) {
  const { sessionId, generation } = JSON.parse(readFileSync(sessionFile, 'utf8'));
  const before = records(sessionId, 'CALL').length;
  c2.notify('term.input', {
    sessionId,
    generation,
    data: `call ${tool} ${JSON.stringify(args)}\r`,
  });
  const call = await poll(
    () =>
      records(sessionId, 'CALL')
        .slice(before)
        .find((row) => row.tool === tool),
    `Guest agent did not call ${tool}`,
  );
  const reply = await poll(
    () => records(sessionId, 'RESULT').find((row) => row.id === call.id),
    `Guest agent received no result for ${tool}`,
  );
  return reply.result;
}

async function checkOutage(c2) {
  await poll(
    async () => {
      const { links } = await c2.call('link.list');
      const link = links.find((entry) => entry.machineId === controllerId);
      return link?.state === 'down';
    },
    'Guest did not mark the controller link down during the cut',
    25_000,
  );

  const isCut = () => (Number(readFileSync(`/sys/class/net/${iface}/flags`, 'utf8')) & 1) === 0;
  assert(isCut(), 'Guest interface recovered before the Library request');
  const response = await callTool(c2, 'read_library', { path: skillPath });
  assert(isCut(), 'Guest interface recovered before the Library response');
  return response;
}

async function cleanup() {
  const errors = [];
  const attempt = async (label, step) => {
    try {
      return await step();
    } catch (error) {
      errors.push(new Error(label, { cause: error }));
    }
  };

  await attempt('Restore guest agents.json', () => {
    if (existsSync(savedAgents)) {
      const original = JSON.parse(readFileSync(savedAgents, 'utf8'));
      if (original === null) rmSync(agentsFile, { force: true });
      else writeFileSync(agentsFile, original);
    }
  });

  const c2 = await attempt('Connect to the guest server for cleanup', connect);
  if (c2) {
    try {
      await attempt('Remove the guest fixture session', async () => {
        if (existsSync(sessionFile)) {
          const { sessionId } = JSON.parse(readFileSync(sessionFile, 'utf8'));
          await c2.call('sessions.remove', { sessionId });
        }
      });
      await attempt('Remove the controller record', () =>
        c2.call('machines.remove', { machineId: controllerId }),
      );
    } finally {
      c2.close();
    }
  }

  if (errors.length) throw new AggregateError(errors, 'Guest fixture cleanup failed');
}

async function main() {
  if (action === 'cleanup') return cleanup();
  if (action === 'setup') {
    const original = existsSync(agentsFile) ? readFileSync(agentsFile, 'utf8') : null;
    const profiles = original === null ? [] : JSON.parse(original);
    assert(Array.isArray(profiles), 'Guest agents.json must hold an array');
    assert(
      !profiles.some((profile) => profile.id === agentId),
      'Guest fixture profile already exists',
    );
    writeFileSync(savedAgents, JSON.stringify(original));
    mkdirSync(recordsDir);
    // The bootstrapped server runs in production mode, where the fake adapter is disabled.
    const fixtureCli = join(scratch, 'claude');
    writeFileSync(fixtureCli, '#!/usr/bin/env node\nimport "./fake-mcp-agent.mjs";\n', {
      mode: 0o700,
    });
    writeFileSync(
      agentsFile,
      JSON.stringify([
        ...profiles,
        {
          id: agentId,
          label: 'Library VM check',
          command: fixtureCli,
          args: ['--records', recordsDir],
          icon: 'terminal',
          color: 'green',
          cwdStrategy: 'workspaceFolder',
        },
      ]),
    );
  }

  const c2 = await connect();
  try {
    if (action === 'setup') return await startAgent(c2);
    if (action === 'read') {
      return {
        browse: await callTool(c2, 'browse_library', { path: parent }),
        skill: await callTool(c2, 'read_library', { path: skillPath }),
        env: await callTool(c2, 'read_library', { path: `${parent}/.env` }),
        traversal: await callTool(c2, 'read_library', { path: `${parent}/../outside/private.md` }),
      };
    }
    if (action === 'outage') return await checkOutage(c2);
  } finally {
    c2.close();
  }
}

if (action === 'outage') {
  const file = join(scratch, 'outage.json');
  try {
    writeFileSync(file, JSON.stringify({ result: await main() }));
  } catch (error) {
    writeFileSync(file, JSON.stringify({ failure: error.message }));
    throw error;
  }
} else {
  console.log(JSON.stringify((await main()) ?? null));
}
