/**
 * Shared driver for the conduit-mcp scenarios (docs/plans/2026-10-25-conduit-mcp-server.plan.md
 * T9.4). Sessions run `fixtures/fake-mcp-agent.mjs`, registered as the agent `e2e-fake-mcp` — the
 * host's e2e-only `fake` adapter matches that id — so the real shim, endpoint, token and notice
 * gate are all in the path. The fake's records are read from the JSONL file it appends per
 * session, never from the terminal stream: ConPTY doubles the cell at every wrap, which corrupted
 * any record wider than the terminal (see the fixture's header).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { evaluateMain, openSession, profileDir, REPO, tapBridge, typeLine } from './harness.mjs';
import { projectedAssignment, saveAssignmentPage } from './permissions-policy-helpers.mjs';

/** The installed-CLI fake (plan 2026-10-27-conduit-mcp-install T5.1); reads Install's entry. */
export const FAKE_CLI = join(REPO, 'test', 'e2e', 'fixtures', 'fake-agent-cli.mjs');

/**
 * A home inside the profile for every config Install reads or writes: HOME/USERPROFILE point at
 * it and the CLIs' own dir overrides are emptied, so nothing reaches the real ~/.claude.json even
 * when this machine sets CLAUDE_CONFIG_DIR, CODEX_HOME or XDG_CONFIG_HOME.
 * @param {string} userDataDir
 */
export function isolatedHome(userDataDir) {
  const homeDir = join(userDataDir, 'home');
  // A real profile has these: Windows PowerShell's GetFolderPath returns '' for a missing
  // AppData\Local, so the launch's default PowerShell session wrote its module cache to
  // `Microsoft\Windows\PowerShell` under its cwd, the repo.
  mkdirSync(join(homeDir, 'AppData', 'Local'), { recursive: true });
  mkdirSync(join(homeDir, 'AppData', 'Roaming'), { recursive: true });
  return {
    homeDir,
    env: {
      HOME: homeDir,
      USERPROFILE: homeDir,
      CLAUDE_CONFIG_DIR: '',
      CODEX_HOME: '',
      XDG_CONFIG_HOME: '',
    },
  };
}

/**
 * `{ [pathKey]: dir + PATH }` under the key this process actually has: on Windows it is `Path`,
 * and a second `PATH` key beside it leaves the child's lookup to chance.
 * @param {string} dir
 */
export function pathWith(dir) {
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  return { [key]: `${dir}${delimiter}${process.env[key] ?? ''}` };
}

/**
 * A `claude` launcher in `binDir` that runs FAKE_CLI as Claude (`--as claude`), so typing `claude`
 * in a Conduit shell is detected as Claude and the fake connects as `claude-code`. A `.cmd` on
 * Windows; on POSIX a `sh` script, which must be executable for the shell's PATH lookup.
 */
export function fakeClaudeOnPath(binDir, recordsDir, label) {
  mkdirSync(binDir, { recursive: true });
  if (process.platform === 'win32') {
    writeFileSync(
      join(binDir, 'claude.cmd'),
      `@"${process.execPath}" "${FAKE_CLI}" --as claude --records "${recordsDir}" --name ${label}\r\n`,
    );
    return;
  }
  const launcher = join(binDir, 'claude');
  writeFileSync(
    launcher,
    `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CLI}" --as claude --records "${recordsDir}" --name ${label} "$@"\n`,
  );
  chmodSync(launcher, 0o755);
}

/** FAKE_CLI's records of `kind` under `label`. */
export function cliRecords(dir, label, kind) {
  const file = join(dir, `${label}.jsonl`);
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.pop();
  return lines.map((l) => JSON.parse(l)).filter((r) => r.kind === kind);
}

/** Settings from the footer, then its MCP tab. */
export async function openMcpSettings(page) {
  await page.locator('.footbtn[title^="Settings"]').click();
  await page.locator('.settings__navitem', { hasText: 'MCP' }).click();
  await page.getByRole('region', { name: 'Agent setup' }).waitFor({ timeout: 10_000 });
}

/** The MCP tab's row for one CLI, by its display name. */
export const installRow = (page, name) => page.getByRole('group', { name, exact: true });

export async function reviewCliSetup(page, row, name) {
  await row.getByRole('button', { name: `Set up Conduit for ${name}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Review agent setup' });
  await dialog.getByRole('button', { name: 'Set up', exact: true }).click();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
}

export async function reviewCliRemoval(page, row, name) {
  await row.getByRole('button', { name: `More actions for ${name}` }).click();
  await page.getByRole('menuitem', { name: 'Remove…', exact: true }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Remove', exact: true });
  await dialog.getByRole('button', { name: 'Remove', exact: true }).click();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
}

/** Case- and separator-insensitive on Windows, as the host compares folders. */
export const normalizePath = (value) => {
  const normalized = resolve(value).replaceAll('\\', '/');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
};

/** The command and shim this build writes into a CLI's entry (spec §3.4). */
export function conduitCommand(app) {
  // The server writes the entry with its own node (process.execPath), which the unpackaged layout
  // (electron/runtime-layout.ts) takes from CONDUIT_NODE_BINARY or else the first node on PATH.
  return evaluateMain(app, ({ app: electronApp }) => {
    const { existsSync } = process.getBuiltinModule('node:fs');
    const path = process.getBuiltinModule('node:path');
    const exe = process.platform === 'win32' ? 'node.exe' : 'node';
    const command =
      process.env.CONDUIT_NODE_BINARY ??
      (process.env.PATH ?? '')
        .split(path.delimiter)
        .filter(Boolean)
        .map((dir) => path.join(dir, exe))
        .find((candidate) => existsSync(candidate));
    const shim = path.join(
      electronApp.getAppPath(),
      'resources',
      'conduit-mcp',
      'conduit-mcp-shim.cjs',
    );
    return { command, shim };
  });
}

export const FAKE_AGENT_ID = 'e2e-fake-mcp';
export const FAKE_QUEUE_AGENT_ID = 'e2e-fake-mcp-queue';
export const FAKE_AGENT = join(REPO, 'test', 'e2e', 'fixtures', 'fake-mcp-agent.mjs');
export const NOTICE = '[conduit] New messages for you. Use the conduit read_inbox tool.';
export const URGENT_NOTICE =
  '[conduit] New messages for you (urgent). Use the conduit read_inbox tool.';

/** One scenario per process, so one profile and one records dir. */
let recordsDir = null;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function until(pred, ms, step = 100) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await pred()) return true;
    if (Date.now() >= deadline) return false;
    await sleep(step);
  }
}

/**
 * A fresh profile with the given fake agents registered, for `runScenario(name, fn, { userDataDir })`.
 * @param {string} label
 * @param {Array<[string, string]>} agents [id, label] pairs
 * @returns {string} the userDataDir
 */
function registerFakeAgents(label, agents) {
  const userDataDir = profileDir(label);
  recordsDir = join(userDataDir, 'e2e-records');
  writeFileSync(
    join(userDataDir, 'agents.json'),
    JSON.stringify(
      agents.map(([id, agentLabel]) => ({
        id,
        label: agentLabel,
        command: process.execPath,
        args: [
          FAKE_AGENT,
          '--records',
          recordsDir,
          ...(id === 'e2e-fake-startup' ? ['--startup-block'] : []),
        ],
        icon: 'terminal',
        color: 'green',
        cwdStrategy: 'workspaceFolder',
      })),
    ),
  );
  return userDataDir;
}

/** @param {string} label @returns {string} the userDataDir */
export function fakeAgentProfile(label) {
  return registerFakeAgents(label, [[FAKE_AGENT_ID, 'Fake MCP']]);
}

export function startupAgentProfile(label) {
  return registerFakeAgents(label, [
    [FAKE_AGENT_ID, 'Fake MCP'],
    ['e2e-fake-startup', 'Startup fake'],
  ]);
}

/**
 * As `fakeAgentProfile`, plus the agent the host's e2e-only `fake-queue` adapter matches: one that
 * accepts input mid-turn (`busyq`), so its notices queue instead of waiting for idle.
 * @param {string} label @returns {string} the userDataDir
 */
export function fakeQueueAgentProfile(label) {
  return registerFakeAgents(label, [
    [FAKE_AGENT_ID, 'Fake MCP'],
    [FAKE_QUEUE_AGENT_ID, 'Fake MCP queue'],
  ]);
}

/** Mirror the latest `mcp:state` broadcast into `window.__mcp`. Idempotent. */
export async function tapMcp(page) {
  await tapBridge(page);
  await page.evaluate(() => {
    if (window.__mcpTapped) return;
    window.__mcpTapped = true;
    window.__mcp = null;
    window.agentDeck.subscribe((m) => {
      if (m.type === 'mcp:state') window.__mcp = m.state;
    });
    window.agentDeck.post({ type: 'ready' });
  });
}

export const mcpState = (page) => page.evaluate(() => window.__mcp);

/** The fake's records of `kind` for a session, in the order it wrote them. */
export function records(sessionId, kind) {
  if (!recordsDir) throw new Error('records: no fakeAgentProfile in this scenario');
  const file = join(recordsDir, `${sessionId}.jsonl`);
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, 'utf8').split('\n');
  // The last piece is '' or a line the fake is still appending: only '\n'-terminated ones count.
  lines.pop();
  return lines.map((l) => JSON.parse(l)).filter((r) => r.kind === kind);
}

/** Open a fake-agent session in `path` and wait for its MCP handshake to finish. */
export async function openFake(page, path, { projectId, agentId = FAKE_AGENT_ID } = {}) {
  const sessionId = await openSession(page, {
    path,
    agentId,
    ...(projectId !== undefined ? { projectId } : {}),
  });
  const ok = await until(() => toolsSeen(sessionId).includes('list_sessions'), 30_000);
  if (!ok) throw new Error(`fake agent in ${sessionId} never listed Conduit's tools`);
  const handle = await handleOf(page, sessionId);
  return { sessionId, handle };
}

/** The session's MCP handle, from the host's `mcp:state`. */
export async function handleOf(page, sessionId) {
  let handle = null;
  await until(async () => {
    const st = await mcpState(page);
    handle = st?.sessions?.[sessionId]?.handle ?? null;
    return handle !== null;
  }, 15_000);
  if (!handle) throw new Error(`no MCP handle for ${sessionId}`);
  return handle;
}

/** Type `call <tool> <json>` into a fake session and resolve its RESULT payload. */
export async function callTool(page, sessionId, tool, args = {}) {
  const before = records(sessionId, 'RESULT').length;
  await typeLine(page, sessionId, `call ${tool} ${JSON.stringify(args)}`);
  let result;
  const ok = await until(() => {
    const recs = records(sessionId, 'RESULT');
    if (recs.length <= before) return false;
    result = recs[recs.length - 1].result;
    return true;
  }, 20_000);
  if (!ok) {
    // Which hop dropped it: the typed line (INPUT), the MCP request (CALL) or its reply (RESULT).
    // A `[conduit]` notice typed into the same prompt shows up here as a mixed INPUT line.
    const tails = ['INPUT', 'CALL', 'RESULT', 'INBOX'].map(
      (kind) => `${kind} ${JSON.stringify(records(sessionId, kind).slice(-3))}`,
    );
    throw new Error(`no RESULT for ${tool} in ${sessionId} within 20 s; ${tails.join('; ')}`);
  }
  return result;
}

/** Submitted lines that are notices (they start with `[conduit]`). */
export function notices(sessionId) {
  return records(sessionId, 'INPUT').filter((r) => r.line.startsWith('[conduit]'));
}

/** Post renderer input (keys) into a session, as the terminal pane does. */
export function keys(page, sessionId, data) {
  return page.evaluate(
    ({ s, d }) => window.agentDeck.post({ type: 'term:input', sessionId: s, data: d }),
    { s: sessionId, d: data },
  );
}

/** Pause or resume notices for a session through the host's `mcp:pause`. */
export function pauseNotices(page, sessionId, paused) {
  return page.evaluate(
    ({ s, p }) => window.agentDeck.post({ type: 'mcp:pause', sessionId: s, paused: p }),
    { s: sessionId, p: paused },
  );
}

/** Flip `conduitMcp` (a server key, D7) and wait for the host to broadcast it back. */
export function setMessaging(page, on) {
  return page.evaluate(
    (want) =>
      new Promise((resolve) => {
        let sent = false;
        const off = window.agentDeck.subscribe((m) => {
          if (m.type !== 'state') return;
          if (!sent) {
            sent = true;
            window.agentDeck.post({ type: 'updateServerSettings', patch: { conduitMcp: want } });
          }
          if (m.settings?.conduitMcp === want) {
            off();
            resolve();
          }
        });
        window.agentDeck.post({ type: 'ready' });
      }),
    on,
  );
}

/**
 * A fake agent's current tool list: its last re-list after a list_changed, else its first. READY
 * alone is not enough to wait on: the shim answers an empty list until Conduit's server is
 * connected, and the tools then arrive through list_changed.
 * @param {(kind: string) => any[]} recordsOf the agent's records of one kind
 */
export function currentTools(recordsOf) {
  const relisted = recordsOf('TOOLS');
  if (relisted.length > 0) return relisted[relisted.length - 1].tools;
  return recordsOf('READY')[0]?.tools ?? [];
}

/** `currentTools` of a session in this scenario's own records dir. */
export const toolsSeen = (sessionId) => currentTools((kind) => records(sessionId, kind));

const SEG = { On: 'on', Off: 'off', Ask: 'ask', Inherit: 'inherit' };
// A layer field equal to the lower point is absent from the projection, so a wait for it never ends.
const NOT_PROJECTED_HINT =
  "A value equal to the lower point is never shown: send 'inherit' or drop the field.";

/**
 * Set one tool's exact session exception through the agent’s Permissions side panel, review the
 * candidate, and wait for the owner to persist its effective legacy projection.
 * @param {'On' | 'Off' | 'Ask' | 'Inherit'} value
 */
export async function enableToolViaDrawer(page, sessionId, tool, value) {
  await tapMcp(page);
  const drawer = await openAgentDrawerFromRow(page, sessionId);
  await drawer.getByText('Advanced settings', { exact: true }).click();
  await drawer.getByRole('button', { name: 'Edit assignment', exact: true }).click();
  const decision = { On: 'allow', Off: 'deny', Ask: 'ask' }[value];
  const matching = drawer
    .locator('.session-permissions__exception')
    .filter({ hasText: `${tool} · Anywhere` });
  if (value === 'Inherit') {
    if ((await matching.count()) > 0) {
      await matching
        .first()
        .getByRole('button', { name: /^Remove exception / })
        .click();
    } else {
      await drawer.getByRole('button', { name: 'Close', exact: true }).click();
      await drawer.waitFor({ state: 'hidden', timeout: 5_000 });
      await closeSettingsPage(page);
      return;
    }
  } else if ((await matching.count()) > 0) {
    await matching.first().getByLabel('Decision').selectOption(decision);
  } else {
    const editor = drawer.getByRole('group', { name: 'Add a change' });
    await editor.getByLabel('Tool').selectOption(tool);
    await editor
      .getByText({ allow: 'Allow', deny: 'Deny', ask: 'Ask' }[decision], { exact: true })
      .click();
    await editor.getByLabel('Where').selectOption('anywhere');
    await editor.getByRole('button', { name: 'Add change' }).click();
  }
  await drawer.getByRole('button', { name: 'Review changes' }).click();
  await drawer.getByRole('button', { name: 'Confirm and save', exact: true }).click();
  const want = value === 'Inherit' ? null : SEG[value];
  try {
    await page.waitForFunction(
      ({ id, t, w }) => (window.__mcp?.policy?.legacy?.sessions?.[id]?.[t]?.access ?? null) === w,
      { id: sessionId, t: tool, w: want },
      { timeout: 10_000 },
    );
  } catch (cause) {
    const seen = await page.evaluate(
      ({ id, t }) => JSON.stringify(window.__mcp?.policy?.legacy?.sessions?.[id]?.[t] ?? null),
      { id: sessionId, t: tool },
    );
    throw new Error(
      `enableToolViaDrawer ${tool} ${value} on ${sessionId}: not projected in 10000 ms (last: ${seen}). ${NOT_PROJECTED_HINT}`,
      { cause },
    );
  }
  await drawer.waitFor({ state: 'hidden', timeout: 5_000 });
  await closeSettingsPage(page);
}

/** Leave the full-screen Settings page if it is open, so the workbench takes input again. */
export async function closeSettingsPage(page) {
  const settings = page.locator('.settings-page');
  if ((await settings.count()) === 0) return;
  await settings.getByRole('button', { name: 'Back to Conduit' }).click();
  await settings.waitFor({ state: 'hidden', timeout: 5_000 });
}

/** Row menu → Permissions ▸ → Customize…; @returns the open drawer locator. */
export async function openAgentDrawerFromRow(page, sessionId) {
  await closeSettingsPage(page);
  await page.locator(`.session[data-sessionid="${sessionId}"]`).click({ button: 'right' });
  await page.locator('.ctxmenu__item', { hasText: /^Permissions/ }).click();
  await page.locator('.ctxmenu__item', { hasText: 'Customize…' }).click();
  const drawer = page.locator('.workspace-permissions__content aside.permissions-drawer');
  await drawer.waitFor({ timeout: 5_000 });
  return drawer;
}

/** The sessions of the latest host `state` (needs `tapBridge`). */
export const sessions = (page) => page.evaluate(() => window.__sessions || []);

/** The id of the sidebar's selected session row (`sessionRowClass({selected: true})`). */
export const activeSessionId = (page) =>
  page.evaluate(
    () =>
      document.querySelector('.session.session--active')?.getAttribute('data-sessionid') ?? null,
  );

/**
 * Save one tool's session rule through the full-assignment CAS path, and
 * wait for the session to reflect it (`'inherit'` = the field is gone).
 * @param {Record<string, string>} patch e.g. `{ when: 'always' }`
 */
export async function setSessionPolicy(page, sessionId, tool, patch) {
  await tapMcp(page);
  await page.waitForFunction(() => Boolean(window.__mcp?.policy?.editToken), undefined, {
    timeout: 10_000,
  });
  const state = await mcpState(page);
  const policy = state.policy;
  const point = { kind: 'session', sessionId };
  const lower = policy.sessions[sessionId]?.inheritedPoint ?? { kind: 'default' };
  const assignment = await projectedAssignment(policy, point, lower, tool, patch);
  if (!assignment) throw new Error('Cannot project a scoped policy fixture');
  const result = await saveAssignmentPage(page, point, assignment, policy.editToken);
  if (!result.ok)
    throw new Error(
      `saveAssignment refused ${tool} ${JSON.stringify(patch)}: ${JSON.stringify(result)}`,
    );
  try {
    await page.waitForFunction(
      ({ id, t, p }) => {
        const layer = window.__mcp?.policy?.legacy?.sessions?.[id]?.[t] ?? {};
        return Object.entries(p).every(([f, v]) =>
          v === 'inherit' ? !(f in layer) : layer[f] === v,
        );
      },
      { id: sessionId, t: tool, p: patch },
      { timeout: 10_000 },
    );
  } catch (cause) {
    const seen = await page.evaluate(
      ({ id, t }) => JSON.stringify(window.__mcp?.policy?.legacy?.sessions?.[id]?.[t] ?? null),
      { id: sessionId, t: tool },
    );
    throw new Error(
      `setSessionPolicy ${tool} ${JSON.stringify(patch)} on ${sessionId}: not projected in 10000 ms (last: ${seen}). ${NOT_PROJECTED_HINT}`,
      { cause },
    );
  }
}

/**
 * Save one tool's default-point rule through the full-assignment CAS path, and wait
 * until the host acknowledges it and its projected `policy.legacy.global` shows every field. Rejects
 * on a refusal or after `ms`.
 * @param {Record<string, string>} policy e.g. `{ access: 'ask' }`
 */
export async function setGlobalPolicy(page, tool, policy, ms = 10_000) {
  await tapMcp(page);
  await page.waitForFunction(() => Boolean(window.__mcp?.policy?.editToken), undefined, {
    timeout: 10_000,
  });
  const state = await mcpState(page);
  const point = { kind: 'default' };
  const assignment = await projectedAssignment(state.policy, point, null, tool, policy);
  if (!assignment) throw new Error('Cannot project a scoped policy fixture');
  const result = await saveAssignmentPage(page, point, assignment, state.policy.editToken);
  if (!result.ok)
    throw new Error(
      `saveAssignment refused ${tool} ${JSON.stringify(policy)}: ${JSON.stringify(result)}`,
    );
  try {
    await page.waitForFunction(
      ({ t, p }) => {
        const layer = window.__mcp?.policy?.legacy?.global?.[t] ?? {};
        return Object.entries(p).every(([f, v]) =>
          v === 'inherit' ? !(f in layer) : layer[f] === v,
        );
      },
      { t: tool, p: policy },
      { timeout: ms },
    );
  } catch (cause) {
    const seen = await page.evaluate(
      (t) => JSON.stringify(window.__mcp?.policy?.legacy?.global?.[t] ?? null),
      tool,
    );
    throw new Error(
      `setGlobalPolicy ${tool} ${JSON.stringify(policy)}: not projected in ${ms} ms (last: ${seen}). ${NOT_PROJECTED_HINT}`,
      { cause },
    );
  }
}

/**
 * Type `call <tool> <json>` without waiting for its result: resolves, once the fake has sent it
 * (its CALL record), the RESULT count before it, for `resultAfter`.
 */
export async function startCall(page, sessionId, tool, args = {}) {
  const before = records(sessionId, 'RESULT').length;
  const calls = records(sessionId, 'CALL').length;
  await typeLine(page, sessionId, `call ${tool} ${JSON.stringify(args)}`);
  const sent = await until(() => records(sessionId, 'CALL').length > calls, 20_000);
  if (!sent) throw new Error(`the fake in ${sessionId} never sent ${tool}`);
  return before;
}

/** The first RESULT payload after the first `before` ones, or null after `ms`. */
export async function resultAfter(sessionId, before, ms) {
  let result = null;
  await until(() => {
    const recs = records(sessionId, 'RESULT');
    if (recs.length <= before) return false;
    result = recs[before].result;
    return true;
  }, ms);
  return result;
}

/** Opens the relevant controls and returns the button that commits the answer. */
export async function askAnswerControl(page, answer) {
  const card = page.locator('.askcard');
  const legacy = card.locator(`button[data-answer="${answer}"]`);
  const next = card.getByRole('button', {
    name: { approve: 'Allow once', deny: 'Deny ▾', always: 'Allow…' }[answer],
    exact: true,
  });
  await next.or(legacy).waitFor();
  if (await legacy.isVisible()) return legacy;
  if (answer === 'approve') return next;
  await next.click();
  if (answer === 'deny') return card.getByRole('button', { name: 'Deny', exact: true });
  await card.getByLabel('Who', { exact: true }).selectOption('session');
  await card.getByLabel('On', { exact: true }).selectOption('anywhere');
  await card.getByLabel('For', { exact: true }).selectOption('session-end');
  return card.getByRole('button', { name: 'Allow', exact: true });
}

/** Answers the shown approval card. @param {'approve' | 'deny' | 'always'} answer */
export async function clickAskAnswer(page, answer) {
  await (await askAnswerControl(page, answer)).click();
}
