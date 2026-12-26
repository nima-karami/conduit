import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assert, profileDir, runScenario } from '../../harness.mjs';

const userDataDir = profileDir();
const policyDir = join(userDataDir, 'conduit-mcp');
const policyPath = join(policyDir, 'policy.json');
const assignment = {
  point: { kind: 'session', sessionId: 'historical-lead' },
  assignment: { profileId: 'lead', onScreenOnly: true, exceptions: [] },
};
mkdirSync(policyDir, { recursive: true });
writeFileSync(
  policyPath,
  JSON.stringify({
    version: 2,
    profiles: [],
    assignments: [assignment],
    overrides: [],
    migratedFrom: 'v0.64',
    notes: { onScreenOnlyOffered: ['historical-lead', 'long-gone'] },
  }),
);

const home = join(userDataDir, 'work');
mkdirSync(home);
writeFileSync(
  join(userDataDir, 'sessions.json'),
  JSON.stringify({
    version: 1,
    sessions: [
      {
        id: 'historical-lead',
        name: 'Release review',
        agentId: 'shell',
        home,
        roots: [],
        status: 'exited',
        createdAt: 1,
        lastActiveAt: 1,
      },
    ],
  }),
);

await runScenario(
  'permissions-upgrade',
  async ({ page, log }) => {
    const notice = page.getByRole('dialog', { name: 'Permissions have a new home' });
    await notice.getByRole('rowheader', { name: 'Release review', exact: true }).waitFor();
    assert(
      (await notice.getByRole('rowheader').count()) === 1,
      'the notice lists an agent that is gone',
    );
    const evidence = process.env.CONDUIT_PERMISSIONS_EVIDENCE_DIR;
    if (evidence) {
      mkdirSync(evidence, { recursive: true });
      await page.screenshot({ path: join(evidence, '00-upgrade.png') });
    }
    const done = notice.getByRole('button', { name: 'Done' });
    await page.waitForFunction(() => document.activeElement?.textContent === 'Done', undefined, {
      timeout: 5_000,
    });
    await done.press('Enter');
    try {
      await notice.waitFor({ state: 'hidden', timeout: 10_000 });
    } catch (failure) {
      log(
        `upgrade notice feedback: ${(await notice.getByRole('alert').allTextContents()).join(' ')}`,
      );
      throw failure;
    }
    const saved = JSON.parse(readFileSync(policyPath, 'utf8'));
    assert(saved.notes.migrationAcknowledged === true, 'upgrade acknowledgement was not durable');
    assert(
      saved.assignments.some(
        (entry) =>
          entry.point.sessionId === 'historical-lead' &&
          entry.assignment.profileId === 'lead' &&
          entry.assignment.onScreenOnly === true,
      ),
      'acknowledgement altered the migrated assignment',
    );
    log('historical upgrade notice and durable keyboard acknowledgement verified');
  },
  { userDataDir, openFolder: false },
);
