import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assert,
  hcTerminalOf,
  logicalLines,
  openSession,
  phase,
  pollUntil,
  runScenario,
  typeLine,
} from '../../harness.mjs';
import { restartServer } from '../../helpers/attention-footer-helpers.mjs';
import {
  autoResumeProfile,
  connectServer,
  paneHas,
  untilClock,
  workFolder,
} from '../../helpers/auto-resume-helpers.mjs';

const { userDataDir, env, fake } = autoResumeProfile('claude-conversation-resume');
const agentsFile = join(userDataDir, 'agents.json');
const [agent] = JSON.parse(readFileSync(agentsFile, 'utf8'));
writeFileSync(agentsFile, JSON.stringify([{ ...agent, id: 'claude' }]));
env.CONDUIT_E2E_CLAUDE_IDENTITY = '1';

await runScenario(
  'claude-conversation-resume',
  async ({ page }) => {
    await page.evaluate(() => {
      window.__terms = {};
    });
    const sid = await openSession(page, { agentId: 'claude', path: workFolder() });
    const sessionsFile = join(userDataDir, 'sessions.json');
    const saved = () =>
      JSON.parse(readFileSync(sessionsFile, 'utf8')).sessions.find((s) => s.id === sid)
        ?.conversationRef;
    const last = (kind) => fake.records(kind).at(-1);
    const waitForSaved = async (id) => {
      const ref = await pollUntil(() => saved()?.conversationId === id && saved(), 15_000);
      assert(ref, `Conversation ${id} was not saved: ${JSON.stringify(saved())}`);
      return ref;
    };

    phase('adopt a live process without a saved conversation');
    await fake.ready();
    assert(!saved(), 'Fixture unexpectedly posted a startup hook');
    const original = hcTerminalOf(userDataDir, sid);
    assert(original?.address, 'First Claude process never started');
    await restartServer(userDataDir);
    const restarted = await connectServer(userDataDir);
    restarted.close();
    assert(
      hcTerminalOf(userDataDir, sid)?.address === original.address,
      'Restart replaced the PTY',
    );

    const { argv } = last('START');
    const sessionFlag = argv.indexOf('--session-id');
    assert(sessionFlag >= 0 && argv[sessionFlag + 1], 'Initial Claude launch had no session ID');
    const initialId = argv[sessionFlag + 1];
    assert(
      await pollUntil(
        async () => {
          if (saved()?.conversationId === initialId) return true;
          await typeLine(page, sid, 'after server restart');
          return false;
        },
        20_000,
        1_000,
      ),
      'The original process did not bind from its next hook',
    );

    phase('follow clear in the adopted process');
    await typeLine(page, sid, '/clear');
    const cleared = await pollUntil(() => {
      const seen = last('IDENTITY');
      return seen?.source === 'clear' && seen.sessionId;
    }, 15_000);
    assert(cleared && cleared !== initialId, 'The fixture did not switch conversations');
    const beforeResume = await waitForSaved(cleared);

    async function relaunch(expected) {
      const count = fake.records('START').length;
      await page.evaluate(
        ({ id, requestId }) =>
          window.agentDeck.post({ type: 'session:restart', sessionId: id, requestId }),
        { id: sid, requestId: 9000 + count },
      );
      const start = await pollUntil(() => fake.records('START')[count], 20_000);
      assert(start, 'Relaunch did not start Claude');
      const resume = start.argv.indexOf('--resume');
      assert(
        resume >= 0 && start.argv[resume + 1] === expected,
        `Wrong resume argv: ${start.argv}`,
      );
      assert(
        await pollUntil(
          async () =>
            (await logicalLines(page, sid))?.some((line) =>
              line.includes(`Trust this folder? [${start.pid}]`),
            ),
          15_000,
        ),
        'The trust prompt did not render',
      );
      return start;
    }

    phase('show a trust prompt that outlasts the original timeout');
    const delayed = await relaunch(cleared);
    assert(await untilClock(delayed.t + 10_500), 'Did not wait past the old timeout');
    assert(
      saved()?.capturedAt.launchId === beforeResume.capturedAt.launchId,
      'Unconfirmed ref changed',
    );
    await page.locator(`.termhost[data-sessionid="${sid}"] .xterm-helper-textarea`).focus();
    await page.keyboard.type('accept trust');
    await page.keyboard.press('Enter');
    assert(
      await pollUntil(() => {
        const ref = saved();
        return (
          ref?.conversationId === cleared &&
          ref.capturedAt.launchId !== beforeResume.capturedAt.launchId
        );
      }, 15_000),
      'The running Claude did not receive input and confirm the saved conversation',
    );

    phase('keep running if Claude continues in a different conversation');
    await relaunch(cleared);
    await typeLine(page, sid, 'continue elsewhere');
    const moved = await pollUntil(() => {
      const seen = last('IDENTITY');
      return seen?.source === 'resume' && seen.sessionId !== cleared && seen.sessionId;
    }, 15_000);
    assert(moved, 'Claude did not receive input and report a different conversation');
    await waitForSaved(moved);
    assert(
      await paneHas(page, sid, 'The agent continued in a different conversation.', 15_000),
      'The pane did not explain the switch',
    );

    phase('offer recovery when Claude exits before confirming');
    await relaunch(moved);
    await typeLine(page, sid, 'exit');
    await page
      .getByRole('heading', { name: 'Could not resume conversation' })
      .waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Retry', exact: true }).waitFor({ state: 'visible' });
    await page
      .getByRole('button', { name: 'Start new conversation', exact: true })
      .waitFor({ state: 'visible' });
    assert(saved()?.conversationId === moved, 'The failed resume changed the saved conversation');
  },
  { userDataDir, env },
);
