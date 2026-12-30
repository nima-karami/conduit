import {
  assert,
  evaluateMain,
  finishScenario,
  launchApp,
  openSession,
  tapBridge,
  typeLine,
} from '../../harness.mjs';
import { mcpState, tapMcp, until } from '../../helpers/conduit-mcp-helpers.mjs';
import { sampleProject } from '../../helpers/sample-project.mjs';
import { patchMain } from '../../main-process-patch.mjs';

try {
  const { app, page } = await launchApp();
  await tapBridge(page);
  await tapMcp(page);
  assert(await until(async () => Boolean((await mcpState(page))?.quiet), 10_000), 'owner state');
  const path = sampleProject().replace(/\\/g, '/');
  const ringing = await openSession(page, { path });
  await openSession(page, { path });
  await patchMain(app, ({ ipcMain }) => {
    globalThis.__seenCalls = [];
    ipcMain.on('to-host', (_event, message) => {
      if (message?.type === 'attention:seen') globalThis.__seenCalls.push(message.episodes);
    });
  });
  // The first seconds belong to terminal startup, when a bell can come from the shell itself.
  await typeLine(
    page,
    ringing,
    'node -e "setTimeout(()=>process.stdout.write(String.fromCharCode(7)),6000)"',
  );
  await page.locator('.needs-bell__dot').waitFor({ timeout: 20_000 });
  await page.locator('.needs-bell').click();
  const news = page.locator('.needs-news .attention-row__open').first();
  await news.waitFor();
  await news.focus();
  await page.keyboard.press('o');
  const sent = () => evaluateMain(app, () => globalThis.__seenCalls.flat());
  assert(
    await until(async () => (await sent()).some((item) => item.sessionId === ringing), 5000),
    'viewing the ringing agent sends attention:seen',
  );
  await page.locator('.needs-bell__dot').waitFor({ state: 'hidden' });
  assert(
    (await sent()).filter((item) => item.sessionId === ringing).length === 1,
    'the viewed episode is sent once',
  );
  await finishScenario(0);
} catch (error) {
  console.error(error);
  await finishScenario(error?.name === 'AssertionError' ? 1 : 2);
}
