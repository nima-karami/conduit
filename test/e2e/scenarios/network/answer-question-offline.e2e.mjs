// The computer of an agent that asked goes away while its question is being answered.
import assert from 'node:assert/strict';
import { finishScenario, phase } from '../../harness.mjs';
import { questionElsewhere } from '../../helpers/question-elsewhere.mjs';

let code = 0;
try {
  await questionElsewhere('answer-question-offline', async (fixture) => {
    const { page, peer, until, asks, fromBell, send, gone } = fixture;
    phase('the machine drops off mid-answer: the text stays and is sent once, later');
    const late = 'Sent only after it came back';
    const waiting = await asks({ kind: 'text', title: 'Last words?', wait_s: 0 });
    const { request_id: lastId } = await waiting();
    const open = await fromBell(page, 'Last words?');
    const box = open.getByRole('textbox', { name: 'Your answer', exact: true });
    await box.click();
    await page.keyboard.type(late);
    await peer.restart(async () => {
      await until('The stopped computer stayed online', async () =>
        (await fixture.directory()).machines.some((m) => m.id === fixture.remote && !m.online),
      );
      await send(open);
      const failure = open.getByRole('alert');
      await failure.waitFor();
      console.log('[phase] offline says', await failure.innerText());
      assert.match(await failure.innerText(), /^Not sent\. /);
      assert.equal(await box.inputValue(), late);
    });
    await until('The computer never came back', async () =>
      (await fixture.directory()).machines.some((m) => m.id === fixture.remote && m.online),
    );
    const state = async () => (await peer.c2.call('events.subscribe')).mcp.requests;
    assert.equal(
      (await state()).open.filter((r) => r.id === lastId).length,
      1,
      'Sent while offline',
    );
    assert.equal(await box.inputValue(), late);
    await until('It could not be sent after reconnecting', async () => {
      if ((await state()).ended.some((r) => r.id === lastId)) return true;
      const button = open.getByRole('button', { name: 'Send', exact: true });
      if ((await button.count()) && (await button.isEnabled())) await button.click();
      return false;
    });
    const ended = (await state()).ended.filter((r) => r.id === lastId);
    assert.equal(ended.length, 1);
    assert.equal(ended[0].state, 'answered');
    assert.equal(ended[0].answer.text, late);
    await gone(page);
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
