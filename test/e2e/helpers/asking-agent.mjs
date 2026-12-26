import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hcTerminalOf, ownHc, pollUntil } from '../harness.mjs';
import { showMachines } from './dashboard.mjs';
import { visibleBox } from './visible-box.mjs';

const wait = 30000;

/** An agent on the second computer that has to ask before it attaches a folder. */
export async function askingAgent({ peer, bName }) {
  const name = 'Release notes';
  const { sessionId } = await peer.c2.call('sessions.create', {
    agentId: 'e2e-fake-mcp',
    home: peer.work,
    name,
  });
  assert((await peer.c2.call('sessions.start', { sessionId })).ok);
  const records = (kind) => {
    const file = join(peer.recordsDir, `${sessionId}.jsonl`);
    if (!existsSync(file)) return [];
    const lines = readFileSync(file, 'utf8').split('\n').slice(0, -1);
    return lines.map((line) => JSON.parse(line)).filter((row) => row.kind === kind);
  };
  assert(await pollUntil(async () => records('READY').length > 0, wait), 'The agent never started');
  // Conduit is open on that machine too, with this session in its window.
  await peer.c2.call('ui.presence', {
    windows: [
      {
        windowId: 1,
        focused: true,
        ready: true,
        visibleSessionIds: [],
        ownedSessionIds: [sessionId],
      },
    ],
  });
  const { editToken } = (await peer.c2.call('events.subscribe')).mcp.policy;
  const saved = await peer.c2.call('mcp.fromRenderer', {
    windowId: 1,
    message: {
      type: 'mcp:saveAssignment',
      requestId: 1,
      point: { kind: 'session', sessionId },
      assignment: {
        profileId: 'worker',
        exceptions: [
          {
            tool: 'attach_folder',
            scope: { kind: 'anywhere' },
            rule: { decision: 'ask', when: 'always' },
          },
        ],
        onScreenOnly: false,
      },
      expectedToken: editToken,
    },
  });
  assert(saved.reply?.result?.ok, JSON.stringify(saved.reply));

  /** Opens its terminal in this window. */
  async function openAgent(page) {
    await showMachines(page);
    await page
      .getByRole('article', { name: bName, exact: true })
      .getByRole('button', { name, exact: true })
      .click();
    await visibleBox(
      page,
      page.locator('.terminal-grid-scroll:visible').filter({ has: page.locator('.xterm') }),
      'terminal of the shared machine',
    );
  }
  /** Typed in a window that shows its terminal. */
  const typedIn = (page) => async (line) => {
    await page.locator('.xterm:visible').click();
    await page.keyboard.insertText(line);
    await page.keyboard.press('Enter');
  };
  /** Typed at the second computer itself, so that no window here opens anything. */
  async function typedThere(line) {
    const terminal = hcTerminalOf(peer.userData, sessionId);
    assert(terminal, 'The agent has no terminal');
    const sent = ownHc(peer.userData, ['send', terminal.address, line]);
    assert.equal(sent.status, 0, sent.out);
  }
  /** Has it ask. Returns what it hears in the end. */
  async function ask(type, folder) {
    const path = join(peer.work, '..', folder);
    mkdirSync(path);
    const before = records('RESULT').length;
    const last = records('CALL').at(-1)?.seq ?? 0;
    await type(`call attach_folder ${JSON.stringify({ path })}`);
    const tail = () => JSON.stringify([...records('INPUT'), ...records('CALL')].slice(-4));
    assert(
      await pollUntil(async () => records('CALL').some((row) => row.seq > last), wait),
      `The agent never made the call: ${tail()}`,
    );
    const waiting = async () => (await peer.c2.call('events.subscribe')).pendingAsks;
    assert(
      await pollUntil(async () => (await waiting()).length > 0, 5000),
      `The machine asks nobody: ${JSON.stringify(records('RESULT').slice(-1))}`,
    );
    return async () => {
      await pollUntil(async () => records('RESULT').length > before, wait);
      return JSON.stringify(records('RESULT')[before]?.result ?? null);
    };
  }
  return { openAgent, typedIn, typedThere, ask };
}

export async function answerQuestion(page, label) {
  const question = page.getByRole('region', { name: 'Agent request', exact: true });
  const button = question.getByRole('button', { name: label, exact: true });
  await visibleBox(page, button, `${label} in the question`);
  assert.equal(await question.getByText(/permission options/).count(), 0);
  await button.click();
  await question.waitFor({ state: 'detached' });
}
