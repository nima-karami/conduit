import assert from 'node:assert/strict';
import { finishScenario, phase } from '../../harness.mjs';
import { answerQuestion, askingAgent } from '../../helpers/asking-agent.mjs';
import { giveControl, withSharedMachine } from '../../helpers/people.mjs';

let code = 0;
try {
  await withSharedMachine('answer-other-machine', async (fixture) => {
    const { page: owner, guest } = fixture;
    phase('an agent on the shared machine has to ask before it attaches a folder');
    const agent = await askingAgent(fixture);
    await agent.openAgent(owner);

    phase('the owner answers it from their own computer');
    const denied = await agent.ask(agent.typedIn(owner), 'denied');
    await answerQuestion(owner, 'Deny');
    assert.match(await denied(), /denied/);
    const allowed = await agent.ask(agent.typedIn(owner), 'allowed');
    await answerQuestion(owner, 'Allow once');
    assert.doesNotMatch(await allowed(), /denied|timeout|null/);

    phase(
      'a guest with Control answers it with nothing open there, and it leaves the owner’s screen',
    );
    await giveControl(fixture);
    await agent.openAgent(owner);
    const byGuest = await agent.ask(agent.typedIn(owner), 'by-guest');
    await answerQuestion(guest.page, 'Allow once');
    assert.doesNotMatch(await byGuest(), /denied|timeout|null/);
    await owner
      .getByRole('region', { name: 'Agent request', exact: true })
      .waitFor({ state: 'detached' });
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
