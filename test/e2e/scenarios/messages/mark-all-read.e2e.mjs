import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  assert,
  closeApp,
  finishScenario,
  fixtureMkdtemp,
  launchApp,
  showRightView,
} from '../../harness.mjs';
import {
  callTool,
  fakeAgentProfile,
  mcpState,
  openFake,
  tapMcp,
  until,
} from '../../helpers/conduit-mcp-helpers.mjs';
import { patchMain } from '../../main-process-patch.mjs';

try {
  const userDataDir = fakeAgentProfile('messages-mark-all');
  const work = fixtureMkdtemp('messages-mark-all-');
  const sentMark = join(work, 'sent-mark');
  const { app, page } = await launchApp({ userDataDir });
  await tapMcp(page);
  const agent = await openFake(page, work);
  const sent = await callTool(page, agent.sessionId, 'send_message', {
    to: ['you'],
    subject: 'Release notes',
    body: 'All checks passed',
  });
  assert(sent.recipients?.[0]?.status === 'queued', 'message queued for the person');
  assert(
    await until(async () => (await mcpState(page))?.youUnread === 1, 10_000),
    'one unread message',
  );
  await showRightView(page, 'messages');
  await page.getByRole('button', { name: 'Filter messages' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Unread (1)' }).click();
  // The row comes back while the copy of it still fades.
  const row = page
    .locator('.attention-row:not([data-farewell], [data-farewell] *)')
    .filter({ hasText: 'Release notes' });
  await row.waitFor();
  const pane = page.locator('#right-pane[data-right-view="messages"]');
  const agentName = await pane.locator('.mcpmsg__scopetext').textContent();
  const bulkMark = pane.getByRole('button', {
    name: `Mark all read for ${agentName}`,
    exact: true,
  });
  await bulkMark.waitFor({ state: 'visible' });
  await row.locator('.attention-row__open').focus();
  await page.keyboard.press('Shift+E');
  await row.waitFor({ state: 'hidden' });
  await page.getByRole('status').filter({ hasText: '1 marked read' }).waitFor();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await row.waitFor();

  await bulkMark.waitFor({ state: 'visible' });
  await bulkMark.click();
  await row.waitFor({ state: 'hidden' });
  const urgent = await callTool(page, agent.sessionId, 'send_message', {
    to: ['you'],
    thread_id: sent.thread_id,
    priority: 'urgent',
    body: 'Stop the release',
  });
  assert(urgent.thread_id === sent.thread_id, 'urgent reply belongs to the marked thread');
  await row.waitFor();
  assert(
    await until(async () => {
      const state = await mcpState(page);
      return state?.youUnread === 1 && state?.youUrgent === 1;
    }, 15_000),
    'only the urgent reply stays unread after the mark is sent',
  );
  await row.waitFor();
  await callTool(page, agent.sessionId, 'send_message', {
    to: ['you'],
    subject: 'Next release',
    body: 'Ready for review',
  });
  await page.locator('.attention-row').filter({ hasText: 'Next release' }).waitFor();

  await patchMain(
    app,
    ({ ipcMain }, path) => {
      const fs = process.getBuiltinModule('node:fs');
      ipcMain.on('to-host', (_event, message) => {
        if (message?.type === 'mcp:markAllRead') fs.writeFileSync(path, JSON.stringify(message));
      });
    },
    sentMark,
  );
  await bulkMark.click();
  assert(!existsSync(sentMark), 'the mark is still inside its Undo window');
  await closeApp(app, page);
  assert(existsSync(sentMark), 'quitting flushes the pending mark');
  await finishScenario(0);
} catch (error) {
  console.error(error);
  await finishScenario(error?.name === 'AssertionError' ? 1 : 2);
}
