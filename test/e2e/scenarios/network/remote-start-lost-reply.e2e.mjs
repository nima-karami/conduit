import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { finishScenario, phase, REPO } from '../../harness.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';
import { checkRemoteAgent, checkStartedTerminal, chooseRemoteAgent } from './remote-start.mjs';

async function lostReply() {
  const scratch = join(REPO, '.autoloop/scratch');
  mkdirSync(scratch, { recursive: true });
  const engineDirectory = mkdtempSync(join(scratch, 'lost-reply-'));
  try {
    cpSync(join(REPO, 'out/server'), engineDirectory, { recursive: true });
    await build({
      entryPoints: [join(REPO, 'apps/engine/main.ts')],
      outfile: join(engineDirectory, 'main.js'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'es2022',
      plugins: [
        {
          name: 'lose-start-reply',
          setup(builder) {
            builder.onResolve({ filter: /^\.\/network\/session\/remote-starts$/ }, () => ({
              path: join(REPO, 'test/e2e/helpers/lose-start-reply.ts'),
            }));
          },
        },
      ],
    });
    await twoEngines(
      'remote-start-lost-reply',
      async ({ page, peer, bName, remote, directory }) => {
        const dialog = await chooseRemoteAgent(page, bName);
        const sessions = async () => (await peer.c2.call('events.subscribe')).sessions;
        assert.equal((await sessions()).length, 0);
        phase('lose the first success and wait for the dialog to ask again');
        await dialog.getByRole('button', { name: 'Start', exact: true }).click();
        const unsure = dialog
          .getByRole('alert')
          .filter({ hasText: /may have started on Second computer/ });
        await unsure.waitFor({ state: 'visible', timeout: 50000 });
        await visibleBox(page, unsure, 'Unconfirmed start');
        await dialog.waitFor({ state: 'hidden', timeout: 45000 });
        const answers = readFileSync(join(engineDirectory, 'answers.jsonl'), 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line));
        assert(answers.length >= 2, 'The Engine should answer the retry');
        const requests = new Set(answers.map((answer) => answer.requestId));
        assert.equal(
          requests.size,
          2,
          'The dialog should issue a new request after transport retries',
        );
        assert.notEqual(answers[0].requestId, answers.at(-1).requestId);
        phase('verify the recovered session in the terminal, Engine and Cloud');
        const running = await checkRemoteAgent(peer, remote, directory);
        assert(
          answers.every((answer) => answer.sessionId === running.session),
          'Both answers must identify the same running session',
        );
        await checkStartedTerminal(page, running);
      },
      { engineDirectory },
    );
  } finally {
    rmSync(engineDirectory, { recursive: true, force: true });
  }
}
let code = 0;
try {
  await lostReply();
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
