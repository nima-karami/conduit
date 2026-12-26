import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { checkWorker, observe, tool } from './network-orchestration-proof.mjs';

export async function proveOwnerFallback({
  page,
  first,
  second,
  report,
  directory,
  log,
  shot,
  checkStep,
}) {
  const workers = [[report.worker, report.launch.label]];
  await checkStep('owner-delivery-failure', async () => {
    // A message to an existing worker doesn't create a new task.
    const launch = {
      ...report.launch,
      requestId: randomUUID(),
      label: 'Owner fallback worker',
      message: 'Report the result to the owner',
    };
    const opened = await tool(first, 'open_session', launch);
    assert(opened.task && opened.task !== report.task);
    const worker = { machine: second.machine, session: opened.session_id };
    assert.notEqual(worker.session, report.worker.session);
    workers.unshift([worker, launch.label]);
    await checkWorker(second, worker, report.parent, launch.message);
    await observe(
      async () =>
        (await directory()).connections.some(
          (c) =>
            c.kind === 'leads' &&
            c.task === opened.task &&
            c.state === 'active' &&
            c.to.session === worker.session,
        ),
      'second assignment',
    );
    const ended = await first.call({ op: 'end-lead' });
    assert.equal(ended.sessionId, first.ready.agentSessionId);
    const text = `Owner report ${randomUUID()}`;
    const args = { task: opened.task, text, requestId: randomUUID() };
    await tool(second, 'submit_worker_report', args, worker.session);
    // Reports to a person are messages. Read the owner's attention items and threads
    // through the same engine calls as the desktop client.
    const read = () => first.call({ op: 'owner-reports', text });
    const reports = await observe(async () => {
      const rows = await read();
      return rows.length && rows;
    }, 'owner report');
    assert.equal(reports.length, 1);
    assert.equal(reports[0].from, `${worker.session}@${worker.machine}`);
    await tool(second, 'submit_worker_report', args, worker.session);
    await page.reload();
    assert.deepEqual(await read(), reports);
    log('The owner received one report after the lead ended');
  });
  await page
    .getByRole('group', { name: 'View', exact: true })
    .getByRole('button', { name: 'Dashboard', exact: true })
    .click();
  await page
    .getByRole('navigation', { name: 'Dashboard' })
    .getByRole('button', { name: /^Agents\b/ })
    .click();
  for (const [target, label] of workers) {
    await page.getByRole('treeitem').filter({ hasText: label }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^Stop/ }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: /^Stop/ }).click();
    // Stop removes the session. Only sessions kept after process exit have an ended row.
    await observe(
      () => second.call({ op: 'worker-removed', sessionId: target.session }),
      'worker removed on its machine',
    );
    await observe(
      async () =>
        !(await directory()).sessions.some(
          (s) => s.machine === target.machine && s.session === target.session,
        ),
      'worker removed from the directory',
    );
  }
  await shot('workers-stopped');
  log('The owner stopped the workers', { count: workers.length });
}
