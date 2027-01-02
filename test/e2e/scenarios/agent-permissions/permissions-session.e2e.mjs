import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assert, openAccountSettings, runScenario } from '../../harness.mjs';
import {
  callTool,
  fakeAgentProfile,
  isolatedHome,
  mcpState,
  openAgentDrawerFromRow,
  openFake,
  tapMcp,
  until,
} from '../../helpers/conduit-mcp-helpers.mjs';
import { pickOption } from '../../helpers/select-helpers.mjs';

const userDataDir = fakeAgentProfile('permissions-session');
const { env } = isolatedHome(userDataDir);
const work = join(userDataDir, 'work');
mkdirSync(work);
writeFileSync(
  join(userDataDir, 'settings.json'),
  JSON.stringify({ version: 1, settings: { conduitMcp: true, restoreSessions: true } }),
);

async function capture(page, name) {
  const dir = process.env.CONDUIT_PERMISSIONS_EVIDENCE_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, name) });
}

await runScenario(
  'permissions-session',
  async ({ page, log }) => {
    await tapMcp(page);
    const session = await openFake(page, work);
    const row = page.locator(`.session[data-sessionid="${session.sessionId}"]`);
    const oldDialog = page.getByRole('dialog', { name: /^Permissions · / });
    const menu = page.locator('.ctxmenu__item', { hasText: /^Permissions/ });

    assert(
      await until(
        async () => (await mcpState(page))?.policy.sessions[session.sessionId] !== undefined,
        10_000,
      ),
      'session has no permission projection',
    );
    await row.click({ button: 'right' });
    try {
      await menu.waitFor({ timeout: 5_000 });
    } catch (error) {
      log(`opened menu: ${(await page.locator('.ctxmenu__item').allTextContents()).join(' | ')}`);
      await capture(page, '01-session-menu-failed.png');
      throw error;
    }
    await capture(page, '01-session-menu.png');
    // Canvas E1: Permissions opens a role submenu beside the row, not a dialog.
    await menu.click();
    const customize = page.locator('.ctxmenu__item', { hasText: 'Customize…' });
    await customize.waitFor();
    assert(
      (await page.locator('.ctxmenu__item', { hasText: 'Role for' }).count()) === 1,
      'the Permissions submenu has no role list',
    );
    assert((await oldDialog.count()) === 0, 'Permissions opened the old dialog');
    await capture(page, '01b-permissions-submenu.png');
    await customize.click();
    const drawer = page.locator('.workspace-permissions__content aside.permissions-drawer');
    await drawer.waitFor();
    assert(
      await drawer.evaluate((node) => node.contains(node.ownerDocument.activeElement)),
      'focus did not enter the Permissions drawer',
    );

    await pickOption(page, drawer, 'Role', 'Lead');
    const review = drawer.getByRole('button', { name: 'Review', exact: true });
    await review.focus();
    await page.keyboard.press('Enter');
    const reviewHeading = drawer.getByRole('heading', { name: /^Review assignment/ });
    await reviewHeading.waitFor();
    const focused = (node) => node === node.ownerDocument.activeElement;
    assert(await reviewHeading.evaluate(focused), 'keyboard review lost focus');
    const back = drawer.getByRole('button', { name: 'Back', exact: true });
    assert(await until(() => back.isEnabled(), 5_000), 'Review did not enable Back');
    await page.keyboard.press('Tab');
    assert(await back.evaluate(focused), 'Tab from the review heading did not reach Back');
    await capture(page, '02-permissions-review.png');
    await page.keyboard.press('Escape');
    await review.waitFor();
    assert(
      await review.evaluate((node) => node === node.ownerDocument.activeElement),
      'returning from review lost focus',
    );
    await review.click();
    await drawer.getByRole('button', { name: 'Confirm and save', exact: true }).click();
    await drawer.waitFor({ state: 'hidden' });

    const readPolicy = () =>
      JSON.parse(readFileSync(join(userDataDir, 'conduit-mcp', 'policy.json'), 'utf8'));
    assert(
      await until(
        async () =>
          readPolicy().assignments.some(
            ({ point, assignment }) =>
              point.kind === 'session' &&
              point.sessionId === session.sessionId &&
              assignment.profileId === 'lead',
          ),
        10_000,
      ),
      'the Lead assignment was not durably written',
    );
    assert(
      await until(
        async () =>
          /^Lead\b/.test((await mcpState(page))?.policy.sessions[session.sessionId]?.label ?? ''),
        10_000,
      ),
      'the session projection does not show the Lead profile',
    );
    await capture(page, '03-lead-applied.png');
    await openAgentDrawerFromRow(page, session.sessionId);
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });

    assert(!(await callTool(page, session.sessionId, 'list_sessions', {}))?.error, 'list_sessions');
    assert(
      await until(
        async () =>
          (await mcpState(page))?.policy.sessions[session.sessionId]?.profileId === 'lead',
        10_000,
      ),
      'owner policy did not retain the saved profile',
    );
    await openAgentDrawerFromRow(page, session.sessionId);
    await drawer.getByRole('button', { name: 'View Activity' }).click();
    await drawer.waitFor({ state: 'hidden' });
    const activity = page.getByRole('region', { name: 'Permissions Activity' });
    await activity.waitFor();
    await activity.getByText('list_sessions', { exact: true }).first().waitFor();
    await capture(page, '11-session-activity.png');

    const settings = page.getByRole('region', { name: 'Settings', exact: true });
    await settings.getByRole('button', { name: 'Back to Conduit' }).click();
    await settings.waitFor({ state: 'hidden' });
    await openAccountSettings(page);
    await settings.getByRole('button', { name: 'Permissions', exact: true }).click();
    await settings.getByRole('switch').first().waitFor();
    const profiles = settings.getByRole('tab', { name: 'Roles', exact: true });
    await profiles.click();
    const workerRow = settings.getByRole('row', { name: /^Worker/ });
    await workerRow.waitFor();
    await capture(page, '13-settings-profiles.png');
    await workerRow.click();
    await settings.getByRole('button', { name: 'Duplicate role' }).click();
    const newRole = page.getByRole('dialog', { name: 'New role', exact: true });
    await newRole.getByLabel('Name', { exact: true }).fill('Review workspace');
    await newRole.getByRole('button', { name: 'Create', exact: true }).click();
    await capture(page, '24-settings-profile-editor.png');
    await settings.getByText('More options', { exact: true }).last().click();
    await pickOption(page, settings, 'Codex mode at launch', 'Workspace write');
    await settings.getByRole('button', { name: 'Review', exact: true }).click();
    const batchReview = page.getByRole('dialog', { name: 'Review', exact: true });
    await batchReview.getByText(/workspace-write/).waitFor();
    await batchReview.getByRole('button', { name: 'Apply', exact: true }).click();
    await batchReview.waitFor({ state: 'hidden' });
    await settings.getByRole('button', { name: 'Back to roles', exact: true }).click();
    const reviewRow = settings.getByRole('row', { name: /^Review workspace/ });
    await reviewRow.waitFor();
    const savedPolicy = JSON.parse(readFileSync(join(userDataDir, 'conduit-mcp', 'policy.json')));
    assert(
      savedPolicy.profiles.some(
        (profile) =>
          profile.name === 'Review workspace' && profile.nativeModes?.codex === 'workspace-write',
      ),
      'the exact reviewed native profile was not persisted',
    );
    await reviewRow.click();
    await settings.getByRole('button', { name: 'Delete', exact: true }).click();
    await page
      .getByRole('dialog', { name: 'Delete Review workspace', exact: true })
      .getByRole('button', { name: 'Review', exact: true })
      .click();
    await settings.getByRole('button', { name: 'Review', exact: true }).click();
    await batchReview.getByRole('button', { name: 'Apply', exact: true }).click();
    await batchReview.waitFor({ state: 'hidden' });
    // The deletion editor hides the profile list before the host acknowledges deletion.
    await settings.getByRole('heading', { name: 'Roles', exact: true }).waitFor();
    await reviewRow.waitFor({ state: 'hidden' });
    const afterDeletion = JSON.parse(readFileSync(join(userDataDir, 'conduit-mcp', 'policy.json')));
    assert(
      !afterDeletion.profiles.some((profile) => profile.name === 'Review workspace'),
      'profile deletion did not persist',
    );
    await profiles.focus();
    await page.keyboard.press('ArrowRight');
    const assignments = settings.getByRole('tab', { name: 'Agents' });
    assert(
      (await assignments.getAttribute('aria-selected')) === 'true',
      'keyboard did not select the Agents tab',
    );
    await settings.getByRole('heading', { name: 'Agents', exact: true }).waitFor();
    await settings.getByRole('button', { name: 'New agents start with' }).waitFor();
    await settings
      .getByRole('row', {
        name: new RegExp(
          await page.evaluate(
            (id) => window.__sessions.find((item) => item.id === id).name,
            session.sessionId,
          ),
        ),
      })
      .getByRole('rowheader')
      .click();
    await settings
      .getByRole('complementary')
      .getByRole('button', { name: 'Role', exact: true })
      .waitFor();
    await capture(page, '14-settings-assignments.png');
    await settings.getByText('Advanced settings', { exact: true }).click();
    await settings.getByRole('button', { name: 'Edit assignment', exact: true }).click();
    await settings.getByRole('heading', { name: /Edit assignment/ }).waitFor();
    await settings.getByRole('button', { name: 'Cancel' }).click();
    await settings.getByText('Advanced settings', { exact: true }).waitFor();
    await assignments.focus();
    await page.keyboard.press('ArrowRight');
    await settings.getByText('No grants').waitFor();
    await capture(page, '07-settings-grants.png');
    await settings.getByRole('tab', { name: 'Activity', exact: true }).click();
    await activity.waitFor();
    log('agent drawer, keyboard tabs, durable exact native profile and scoped Activity verified');
  },
  { userDataDir, env },
);
