import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { assert, pollUntil, runScenario } from '../../harness.mjs';
import { onPath } from '../../hc-binary.mjs';
import {
  callTool,
  fakeAgentProfile,
  isolatedHome,
  openFake,
  setSessionPolicy,
  tapMcp,
} from '../../helpers/conduit-mcp-helpers.mjs';

const userDataDir = fakeAgentProfile('conduit-session-context');
const { homeDir, env } = isolatedHome(userDataDir);
const configDir = join(homeDir, '.claude');
const cwd = join(userDataDir, 'workspace');
const globalOutput = join(userDataDir, 'global-hook.out');
const launcher = join(userDataDir, 'runtime', 'agent-setup', 'conduit-hook-launcher.sh');
const hook = join(userDataDir, 'runtime', 'agent-setup', 'conduit-hook.cjs');
const quote = (s) => `'${s.replaceAll("'", "'\\''")}'`;
const node = process.env.CONDUIT_NODE_BINARY ?? process.execPath;
const claude = process.env.CONDUIT_E2E_CLAUDE_BINARY ?? onPath('claude');
const agentId = 'session-context-claude';
mkdirSync(configDir, { recursive: true });
mkdirSync(cwd);
const agentsFile = join(userDataDir, 'agents.json');
writeFileSync(
  agentsFile,
  JSON.stringify([
    ...JSON.parse(readFileSync(agentsFile, 'utf8')),
    {
      id: agentId,
      label: 'Claude loopback',
      command: claude,
      args: ['--print', '--model', 'sonnet', 'Reply OK.'],
      cwdStrategy: 'workspaceFolder',
      color: 'green',
      icon: 'terminal',
    },
  ]),
);

// Windows exercises suppression with the CLI's own hook shell, while the managed global hook is POSIX-only.
const globalCommand =
  process.platform === 'win32'
    ? `${quote(node)} ${quote(hook)} session-context claude`
    : `/bin/sh ${quote(launcher)} session-context claude`;
writeFileSync(
  join(configDir, 'settings.json'),
  JSON.stringify({
    hooks: {
      SessionStart: [
        { hooks: [{ type: 'command', command: `${globalCommand} | tee ${quote(globalOutput)}` }] },
      ],
    },
  }),
);

const modelRequests = [];
const model = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (req.url?.startsWith('/v1/messages?') || req.url === '/v1/messages')
    modelRequests.push(Buffer.concat(chunks).toString('utf8'));
  res.writeHead(400, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify({
      type: 'error',
      error: { type: 'invalid_request_error', message: 'End of loopback test' },
    }),
  );
});
model.listen(0, '127.0.0.1');
await once(model, 'listening');

await runScenario(
  'conduit-session-context',
  async ({ page, log }) => {
    try {
      assert(claude, 'Set CONDUIT_E2E_CLAUDE_BINARY to a Claude Code executable');
      await tapMcp(page);
      const lead = await openFake(page, cwd);
      await setSessionPolicy(page, lead.sessionId, 'open_session', {
        access: 'on',
        when: 'always',
      });
      const opened = await callTool(page, lead.sessionId, 'open_session', {
        agent: agentId,
        path: cwd,
        label: 'Claude helper',
        focus: false,
      });
      assert(opened.handle, `open_session failed: ${JSON.stringify(opened)}`);
      const request = await pollUntil(() => modelRequests[0], 35_000);
      assert(request, 'Claude did not send a request to the loopback API');
      const prefix = `You are in Conduit session ${opened.handle} (id ${opened.session_id})`;
      const spans = request.split('You are in Conduit session ');
      assert(spans.length === 2, `Expected one context block, got ${spans.length - 1}`);
      assert(request.includes(prefix), 'Context omitted the helper identity');
      assert(
        request.includes(`Your parent is ${lead.handle}: it directs this session.`),
        'Context omitted the lead',
      );
      assert(existsSync(globalOutput), 'Claude did not run the global SessionStart hook');
      assert(readFileSync(globalOutput, 'utf8') === '', 'The global hook printed');
      const guide = await callTool(page, lead.sessionId, 'read_guide');
      assert(guide.guide?.includes('# Conduit'), JSON.stringify(guide));
      log(
        'Model request contained exactly one context block naming the Claude helper and its lead',
      );
    } finally {
      model.closeAllConnections();
      model.close();
    }
  },
  {
    userDataDir,
    env: {
      ...env,
      CLAUDE_CONFIG_DIR: configDir,
      CLAUDECODE: '',
      CLAUDE_CODE_OAUTH_TOKEN: '',
      ANTHROPIC_AUTH_TOKEN: '',
      ANTHROPIC_API_KEY: 'conduit-e2e-loopback',
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${model.address().port}`,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      CLAUDE_CODE_USE_BEDROCK: '',
      CLAUDE_CODE_USE_VERTEX: '',
      CLAUDE_CODE_USE_FOUNDRY: '',
    },
  },
);
