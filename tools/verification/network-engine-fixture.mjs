// Owns one standalone Engine for network-runtime-proof, including its private hc instance.
// The operator approves the ordinary device join in the signed-in proof browser.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(import.meta.url);
const fakeAgent = new URL('../../test/e2e/fixtures/fake-mcp-agent.mjs', import.meta.url);
const shellArg = (value) => `'${value.replaceAll("'", "'\\''")}'`;

function fakeCodexArgs(recordsDir, args) {
  const readFlag = (key) => {
    const prefix = `mcp_servers.conduit.${key}=`;
    const value = args.find((arg, index) => args[index - 1] === '-c' && arg.startsWith(prefix));
    assert(value, `Engine did not wire Codex MCP ${key}`);
    return value.slice(prefix.length);
  };
  const command = /^'([^']+)'$/.exec(readFlag('command'))?.[1];
  const argsLiteral = readFlag('args');
  assert(command && /^\['[^']*'(?:,'[^']*')*\]$/.test(argsLiteral), 'Unexpected Codex MCP wiring');
  const shimArgs = Array.from(argsLiteral.matchAll(/'([^']*)'/g), (match) => match[1]);
  assert.equal(readFlag('env'), "{ELECTRON_RUN_AS_NODE='1'}");
  assert.equal(readFlag('env_vars'), "['CONDUIT_SESSION_TOKEN']");
  const config = join(recordsDir, `codex-${process.pid}.json`);
  writeFileSync(
    config,
    JSON.stringify({
      mcpServers: { conduit: { command, args: shimArgs, env: { ELECTRON_RUN_AS_NODE: '1' } } },
    }),
    { mode: 0o600 },
  );
  return ['--mcp-config', config, ...args];
}

async function fakeWorker(harness, recordsDir, args) {
  const fakeArgs = harness === 'codex' ? fakeCodexArgs(recordsDir, args) : args;
  process.argv = [process.execPath, fileURLToPath(fakeAgent), '--records', recordsDir, ...fakeArgs];
  await import(fakeAgent.href);
}

function configureEngine(tag, { userData, recordsDir }, isolatedHome, profiles) {
  const bin = join(userData, 'fake-harnesses');
  mkdirSync(bin, { mode: 0o700 });
  const agents = ['claude', 'codex'].map((harness) => {
    const command = join(bin, harness);
    const launcher = [process.execPath, script, '--fake-worker', harness, recordsDir];
    writeFileSync(command, `#!/bin/sh\nexec ${launcher.map(shellArg).join(' ')} "$@"\n`, {
      mode: 0o700,
    });
    return {
      id: `network-fixture-${harness}`,
      label: tag,
      command,
      args: harness === 'claude' ? ['--model', 'sonnet'] : [],
      icon: 'terminal',
      color: 'green',
      cwdStrategy: 'workspaceFolder',
    };
  });
  const { HOME, USERPROFILE } = isolatedHome(userData).env;
  return {
    agents,
    env: {
      HOME,
      USERPROFILE,
      CLAUDE_CONFIG_DIR: profiles.claude?.root ?? '',
      CODEX_HOME: profiles.codex?.root ?? '',
      ...(process.env.NODE_EXTRA_CA_CERTS && {
        NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS,
      }),
      CONDUIT_USER_XDG_CONFIG_HOME: '',
      CONDUIT_USER_XDG_STATE_HOME: '',
    },
  };
}

function recordId(value) {
  assert(typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value), 'Expected a record ID');
  return value;
}

const respond = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

async function runFixture(tag) {
  assert(process.platform !== 'win32', 'This fixture needs POSIX executable launchers');
  assert(tag, 'Expected a fixture tag');
  const bareTag = tag.replace(/^<(.+)>$/, '$1');
  assert(/^[A-Za-z0-9][A-Za-z0-9 _-]{0,31}$/.test(bareTag), 'Invalid fixture tag');
  const echoLabel = `<${bareTag} echo>`;
  const agentLabel = `<${bareTag} lead>`;
  assert(isAbsolute(process.env.TMPDIR ?? ''), 'Set TMPDIR to an isolated absolute directory');
  const configPath = process.env.CONDUIT_PROOF_CONFIG ?? '';
  assert(isAbsolute(configPath), 'Set CONDUIT_PROOF_CONFIG to an absolute proof file');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('GIT_')) delete process.env[key];
  }
  const profiles = config.profiles ?? {};
  for (const profile of [profiles.claude, profiles.codex]) {
    assert(profile === undefined || isAbsolute(profile.root), 'Profile roots must be absolute');
  }
  // The e2e harness logs progress on console.log. Keep stdout reserved for the JSON line protocol.
  console.log = console.error;
  const { agentRecords, agentTools, callTool, ECHO_AGENT, startAgent, startServer } = await import(
    '../../test/e2e/helpers/net-helpers.mjs'
  );
  const { isolatedHome } = await import('../../test/e2e/helpers/conduit-mcp-helpers.mjs');
  const { assignProfileCas } = await import(
    '../../test/e2e/helpers/permissions-policy-helpers.mjs'
  );
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const lines = input[Symbol.asyncIterator]();
  const closeInput = () => {
    input.close();
    process.stdin.pause();
  };
  process.once('SIGINT', closeInput);
  process.once('SIGTERM', closeInput);
  try {
    const server = await startServer(bareTag.replaceAll(' ', '-'), {
      engineDirectory: process.env.CONDUIT_PROOF_ENGINE,
      serverEnv: {
        CONDUIT_CLOUD_ORIGIN: config.origin,
        CONDUIT_E2E: '1',
        GIT_ALLOW_PROTOCOL: 'file',
      },
      configure: (paths) => configureEngine(`<${bareTag} worker>`, paths, isolatedHome, profiles),
    });
    try {
      async function startEcho(name) {
        const { sessionId: echoSessionId } = await server.c2.call('sessions.create', {
          agentId: ECHO_AGENT,
          home: server.work,
          name,
        });
        server.c2.notify('term.resize', { sessionId: echoSessionId, cols: 80, rows: 24 });
        const echo = await server.c2.call('sessions.start', { sessionId: echoSessionId });
        assert(echo.ok, `Echo start: ${JSON.stringify(echo)}`);
        assert('generation' in echo, 'Echo must be live');
        return echoSessionId;
      }
      const echoSessionId = await startEcho(echoLabel);
      const agent = await startAgent(server, [], agentLabel);
      const lead = await assignProfileCas(
        server.c2,
        { kind: 'session', sessionId: agent.sessionId },
        'lead',
        { claimSessions: true },
      );
      assert(lead.reply?.result?.ok === true, `Lead assignment: ${JSON.stringify(lead)}`);
      respond({
        event: 'ready',
        version: server.version,
        echoSessionId,
        echoLabel,
        agentLabel,
        agentSessionId: agent.sessionId,
        work: server.work,
      });

      for await (const line of { [Symbol.asyncIterator]: () => lines }) {
        let id;
        try {
          const command = JSON.parse(line);
          id = command.id;
          let value;
          if (command.op === 'stop') {
            await server.stop();
            respond({ id, ok: true, value: null });
            break;
          }
          if (command.op === 'join') {
            const name = await server.c2.call('machine.change', { set: 'name', to: config.name });
            assert(name.ok, 'Engine name change failed');
            const reply = await server.c2.call('network.join', { origin: config.origin });
            assert(reply.ok, `Machine join failed: ${reply.error}`);
            value = { code: reply.value.code };
          } else if (command.op === 'apply') {
            const client = randomUUID();
            const request = { network: command.network, choices: [] };
            const invoke = (call, body) =>
              server.c2.call('workbench.call', { client, call, args: [body] });
            await server.c2.call('workbench.open', { client });
            try {
              const plan = await invoke('library.preview', request);
              assert.deepEqual(plan.conflicts, []);
              assert.deepEqual(plan.interrupted, []);
              if (command.expected !== null) {
                for (const harness of ['claude', 'codex']) {
                  assert(
                    plan.files.some(
                      (file) => file.harness === harness && file.after?.includes(command.expected),
                    ),
                    'Expected the approved marker in both previews',
                  );
                }
              }
              if (plan.files.length)
                await invoke('library.confirm', { ...request, token: plan.token });
              value = null;
            } finally {
              await server.c2.call('workbench.close', { client });
            }
          } else if (command.op === 'phone') {
            const label = 'Phone echo';
            value = { label, session: await startEcho(label) };
          } else if (command.op === 'leave') {
            const reply = await server.c2.call('network.leave', {});
            assert(reply.ok, 'Could not leave');
            value = null;
          } else if (command.op === 'call' || command.op === 'launch-without-result') {
            const waitForResult = command.op === 'call';
            assert(waitForResult || command.tool === 'open_session', 'Expected a launch call');
            assert(
              typeof command.tool === 'string' && /^\w+$/.test(command.tool),
              'Expected a tool',
            );
            // A browser may have taken control since launch. Reclaim the live
            // generation through the fixture's local connection before typing.
            const sessionId = recordId(command.sessionId ?? agent.sessionId);
            const live = await server.c2.call('sessions.start', { sessionId, mode: 'view' });
            assert(live.ok && 'generation' in live, 'The selected session must already be live');
            server.c2.notify('term.resize', { sessionId, cols: 100, rows: 30, claim: true });
            server.c2.notify('term.input', {
              sessionId,
              generation: live.generation,
              data: '\r',
            });
            const target = {
              sessionId,
              generation: live.generation,
              recordId: recordId(command.recordId ?? sessionId),
            };
            try {
              value = await callTool(server, target, command.tool, command.args ?? {}, {
                clearDraft: true,
                waitForResult,
              });
              if (!waitForResult) value = { outcome: 'unobserved' };
            } catch (error) {
              const inputs = agentRecords(server, target.recordId ?? target.sessionId, 'INPUT');
              console.error(
                'Input records',
                inputs.map((r) => [
                  r.line.length,
                  r.line.includes(`call ${command.tool}`),
                  r.line.startsWith('call '),
                ]),
              );
              throw error;
            }
          } else if (command.op === 'worker-ready') {
            const id = recordId(command.sessionId);
            const records = agentRecords(server, id, 'ARGV');
            assert(records.length <= 1, 'Duplicate worker process');
            value = records.length === 1 && agentTools(server, id).includes('submit_worker_report');
          } else if (command.op === 'owner-reports') {
            const { mcp } = await server.c2.call('events.subscribe');
            const reports = [];
            for (const item of mcp.attention) {
              if (item.reason !== 'message-to-you') continue;
              const { reply } = await server.c2.call('mcp.fromRenderer', {
                windowId: 1,
                message: { type: 'mcp:thread:get', requestId: 1, threadId: item.threadId },
              });
              assert(reply?.thread, 'Missing owner thread');
              for (const m of reply.thread.messages)
                if (m.body === command.text && m.kind === 'done' && m.to.includes('you'))
                  reports.push({ id: m.messageId, from: m.from });
            }
            value = reports;
          } else if (command.op === 'worker-removed') {
            const id = recordId(command.sessionId);
            const snapshot = await server.c2.call('events.subscribe');
            value = !snapshot.sessions.some((session) => session.id === id);
          } else if (command.op === 'end-lead') {
            await server.c2.call('sessions.remove', { sessionId: agent.sessionId });
            const snapshot = await server.c2.call('events.subscribe');
            assert(
              !snapshot.sessions.some(({ id }) => id === agent.sessionId),
              'Lead session is still present',
            );
            value = { sessionId: agent.sessionId };
          } else {
            throw new Error('Unknown operation');
          }
          respond({ id, ok: true, value });
        } catch (error) {
          respond({ id, ok: false, error: error.message });
        }
      }
    } finally {
      await server.stop();
    }
  } finally {
    closeInput();
    process.off('SIGINT', closeInput);
    process.off('SIGTERM', closeInput);
  }
}

try {
  const [, , mode, ...args] = process.argv;
  if (mode === '--fake-worker') await fakeWorker(...args.slice(0, 2), args.slice(2));
  else await runFixture(mode);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
