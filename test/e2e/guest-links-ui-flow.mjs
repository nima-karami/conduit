import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APP_VERSION } from './auto-resume-helpers.mjs';
import { c2Auth } from './c2-auth.mjs';
import { C2 } from './c2-peer.mjs';
import {
  callTool,
  fakeAgentProfile,
  keys,
  openFake,
  records,
  resultAfter,
  tapMcp,
  until,
} from './conduit-mcp-helpers.mjs';
import {
  assert,
  evaluateMain,
  launchApp,
  openSession,
  phase,
  pollUntil,
  profileDir,
  showRightView,
  waitForOutput,
} from './harness.mjs';
import { SERVER_PROTOCOL_GENERATION, teardownNames } from './harness-server-teardown.mjs';
import { patchMain } from './main-process-patch.mjs';
import { defaultShellAgent } from './platform.mjs';
import { moveViaPicker } from './sidebar-tree-helpers.mjs';

const timeout = 20_000;
const payload = Buffer.from([0, 255, 13, 128, 45]);
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/WioAAAAASUVORK5CYII=',
  'base64',
);

export async function guestPort() {
  const listen = (server, port) =>
    new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => resolve(server.address().port));
    });
  const close = (server) => new Promise((resolve) => server.close(() => resolve()));
  for (let attempt = 0; attempt < 10; attempt++) {
    const link = createServer();
    const pairing = createServer();
    try {
      const port = await listen(link, 0);
      if (port === 65535) continue;
      await listen(pairing, port + 1);
      return port;
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
    } finally {
      await Promise.all([close(link), close(pairing)]);
    }
  }
  throw new Error('No adjacent ephemeral ports available for guest pairing');
}

function settings(dir, theme) {
  writeFileSync(
    join(dir, 'settings.json'),
    JSON.stringify({ version: 1, settings: { conduitMcp: true, ...(theme ? { theme } : {}) } }),
  );
}

export async function connectLinksHost(dir) {
  const { serverEndpoint } = teardownNames(dir, process.platform, tmpdir());
  let client;
  const ok = await pollUntil(
    async () => {
      try {
        client = await C2.open(serverEndpoint);
        await client.call('hello', {
          appVersion: APP_VERSION,
          generation: SERVER_PROTOCOL_GENERATION,
          auth: c2Auth(dir),
        });
        return true;
      } catch {
        client?.close();
        return false;
      }
    },
    timeout,
    250,
  );
  assert(ok, 'the app server pipe never accepted a hello');
  return client;
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });

async function visibleAndOnscreen(page, locator) {
  await locator.waitFor({ state: 'visible', timeout });
  const box = await locator.boundingBox();
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert(
    box &&
      box.x >= 0 &&
      box.y >= 0 &&
      box.x + box.width <= viewport.width + 1 &&
      box.y + box.height <= viewport.height + 1,
    `surface is off-screen: ${JSON.stringify({ box, viewport })}`,
  );
  return box;
}

async function shot(page, locator, name) {
  const clip = await visibleAndOnscreen(page, locator);
  const dir = process.env.CONDUIT_E2E_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}.png`), clip, timeout });
}

async function type(page, field, text) {
  await field.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(text);
}

export function guestLinksProfile(theme) {
  const profile = fakeAgentProfile('guest-links-ann');
  settings(profile, theme);
  return profile;
}

export async function driveGuestLinks(
  { app: annApp, page: ann, userDataDir, log },
  { theme, capture, prepare, withMachine, withOffline } = {},
) {
  const seen = new Set();
  let samApp;
  const visual = async (page, locator, name) => {
    if (!capture || seen.has(name)) return;
    seen.add(name);
    await locator.waitFor({ state: 'visible', timeout });
    await capture(page, page === ann ? annApp : samApp.app, `links-${name}`);
  };
  const samProfile = profileDir('guest-links-sam');
  settings(samProfile, theme);
  samApp = await launchApp({
    userDataDir: samProfile,
    openFolder: false,
    env: { CONDUIT_E2E: '1' },
  });
  const sam = samApp.page;
  let annServer;
  let samServer;
  try {
    await prepare?.(annApp);
    await prepare?.(samApp.app);
    annServer = await connectLinksHost(userDataDir);
    samServer = await connectLinksHost(samProfile);
    const port = await guestPort();
    const address = `127.0.0.1:${port}`;
    await annServer.call('serverSettings.patch', {
      patch: { networkBindHost: '127.0.0.1', networkPort: port, networkSelfName: 'Ann' },
    });
    await samServer.call('serverSettings.patch', { patch: { networkSelfName: 'Sam' } });
    const annId = (await annServer.call('link.list')).machineId;
    const samId = (await samServer.call('link.list')).machineId;

    phase('Open Links tools and keep the copied invite running');
    const links = ann.getByRole('region', { name: 'Links', exact: true });
    await shot(ann, links, '00-links');
    await visual(ann, links.getByText('Link a machine or person…'), 'NX2_0_1-panel-empty');
    const search = button(links, 'Search links');
    await search.click();
    await ann.keyboard.type('missing');
    await visual(ann, links.getByText('No links match “missing”'), 'panel-search-no-match');
    await links.getByText('No links match “missing”').waitFor({ timeout });
    await ann.keyboard.press('Escape');
    assert(
      await search.evaluate((el) => document.activeElement === el),
      'search did not regain focus',
    );
    await button(links, 'Links view').click();
    const viewMenu = ann.getByRole('menu', { name: 'Links view' });
    await shot(ann, viewMenu, '00-view-menu');
    await visual(ann, viewMenu, 'NX2_0_5-panel-sort-show');
    await viewMenu.getByRole('menuitemradio', { name: 'Name', exact: true }).click();
    await viewMenu.getByRole('menuitemradio', { name: 'People', exact: true }).click();
    await visual(
      ann,
      viewMenu.getByRole('menuitem', { name: 'Reset', exact: true }),
      'panel-sort-reset',
    );
    await viewMenu.getByRole('menuitem', { name: 'Reset', exact: true }).click();
    await ann.keyboard.press('Escape');

    const openNewLink = async (page, choice) => {
      await button(page, 'Add link').click();
      const choose = dialog(page, 'New link');
      await shot(page, choose, `00-new-link-${choice}`);
      const rows = await choose.getByRole('button').evaluateAll((buttons) =>
        buttons.map((button) => {
          const { textAlign, textTransform, letterSpacing, clipPath } = getComputedStyle(button);
          const title = button.querySelector('strong');
          const description = button.querySelector('span');
          return (
            !button.classList.contains('btn') &&
            textAlign === 'start' &&
            textTransform === 'none' &&
            letterSpacing === 'normal' &&
            clipPath === 'none' &&
            !!title &&
            !!description &&
            title.getBoundingClientRect().bottom <= description.getBoundingClientRect().top
          );
        }),
      );
      assert(
        rows.length === 3 && rows.every(Boolean),
        'rich choices inherited label styling or overlapped',
      );

      if (choice === 'Invite someone') await visual(page, choose, 'NXS1_02-new-link');
      await choose.getByRole('button', { name: new RegExp(choice) }).click();
    };
    await openNewLink(ann, 'Invite someone');
    const invite = dialog(ann, 'Invite someone');
    const inviteText = invite.locator('pre.guest-dialog__code');
    const waiting = links.getByRole('treeitem', { name: /Invite waiting/ });
    await inviteText.waitFor({ timeout });
    await button(invite, 'Close, keep waiting').click();
    await openNewLink(ann, 'I have an invite');
    const blockedJoin = dialog(ann, 'Join an invite');
    await blockedJoin
      .getByRole('alert')
      .getByText('You have an invite waiting. Cancel it first.')
      .waitFor({ timeout });
    await shot(ann, blockedJoin, '00-invite-blocks-join');
    await button(blockedJoin, 'Cancel invite').click();
    await waiting.waitFor({ state: 'hidden', timeout });
    await ann.keyboard.press('Escape');
    await blockedJoin.waitFor({ state: 'hidden', timeout });
    await openNewLink(ann, 'Invite someone');
    await inviteText.waitFor({ timeout });
    assert((await inviteText.innerText()).includes(address), 'missing the advertised address');
    const codeBlock = await inviteText.innerText();
    await visual(ann, invite, 'NXS1_03-send-invite');
    await invite.getByText('Trouble connecting?').click();
    await invite
      .getByText(`forward ports ${port} and ${port + 1}`, { exact: false })
      .waitFor({ timeout });
    await shot(ann, invite, '01-invite');
    await button(invite, 'Copy invite').click();
    await button(invite, 'Copied').waitFor({ timeout });
    let copiedInvite = await evaluateMain(annApp, ({ clipboard }) => clipboard.readText());
    assert(
      copiedInvite.replaceAll('\r\n', '\n').startsWith(codeBlock),
      'Copy invite did not copy the address and words',
    );

    await ann.keyboard.press('Escape');
    await invite.waitFor({ state: 'hidden', timeout });
    await shot(ann, waiting, '01-pending');
    await visual(ann, waiting, 'NX2_0_2-pending-invite');
    await waiting.press('Enter');
    assert((await inviteText.innerText()) === codeBlock, 'reopening changed the invite');

    await openNewLink(sam, 'I have an invite');
    const joinInvite = dialog(sam, 'Join an invite');
    await shot(sam, joinInvite, '02-join');
    await visual(sam, joinInvite, 'join-empty');
    const paste = joinInvite.getByLabel('Paste the invite they sent you');
    await paste.click();
    await sam.keyboard.type('missing code');
    await button(joinInvite, 'Join').click();
    await joinInvite
      .getByRole('alert')
      .getByText('That doesn’t look like a Conduit invite.', { exact: false })
      .waitFor({ timeout });
    await visual(sam, joinInvite.getByRole('alert'), 'join-parse-error');
    if (capture) {
      const unreachablePort = await guestPort();
      await type(sam, paste, copiedInvite.replace(address, `127.0.0.1:${unreachablePort}`));
      await button(joinInvite, 'Join').click();
      await visual(sam, button(joinInvite, 'Retry'), 'NXS1_06-join-unreachable-retry');
      await button(joinInvite, 'Close').click();
      await openNewLink(sam, 'I have an invite');
      const lines = copiedInvite.split(/\r?\n/);
      lines[2] =
        lines[2] === 'abandon ability able' ? 'ability able abandon' : 'abandon ability able';
      await type(sam, paste, lines.join('\n'));
      await button(joinInvite, 'Join').click();
      await visual(sam, joinInvite.getByText('The invite words did not match.'), 'invite-failed');
      await button(joinInvite, 'Close').click();
      await ann.keyboard.press('Escape');
      await invite.waitFor({ state: 'hidden', timeout });
      const pending = (await annServer.call('link.list')).pendingInvite;
      if (pending) await annServer.call('pairing.cancel', { pairingId: pending.pairingId });
      await openNewLink(ann, 'Invite someone');
      await inviteText.waitFor({ timeout });
      await button(invite, 'Copy invite').click();
      await button(invite, 'Copied').waitFor({ timeout });
      copiedInvite = await evaluateMain(annApp, ({ clipboard }) => clipboard.readText());
      await openNewLink(sam, 'I have an invite');
    }
    await paste.click();
    await sam.keyboard.press('ControlOrMeta+a');
    // The two hidden Chromium instances can have separate clipboards under headless ozone.
    await evaluateMain(
      samApp.app,
      ({ clipboard }, text) => clipboard.writeText(text),
      copiedInvite,
    );
    await sam.keyboard.press('ControlOrMeta+v');
    await joinInvite.getByText(`Found ${address}`, { exact: false }).waitFor({ timeout });
    await visual(sam, joinInvite, 'NXS1_05-join-parsed');
    await button(joinInvite, 'Join').click();

    phase('Compare the fingerprint and confirm both names');
    await joinInvite.getByText('Ann invited you as a guest.').waitFor({ timeout });
    await invite.getByText('Inviting Sam as a guest.').waitFor({ timeout });
    assert(
      (await joinInvite.locator('.guest-dialog__code').innerText()) ===
        (await invite.locator('.guest-dialog__code').innerText()),
      'pairing dialogs show different fingerprints',
    );
    await shot(ann, invite, '03-inviter-fingerprint');
    if (capture) {
      await ann.keyboard.press('Escape');
      await invite.waitFor({ state: 'hidden', timeout });
      const pendingCompare = links.getByRole('treeitem', { name: /Invite compare words/ });
      await visual(ann, pendingCompare, 'NXS1_07-pending-compare-words');
      await pendingCompare.press('Enter');
    }
    await visual(ann, invite, 'NXS1_08-inviter-compare-words');
    await visual(sam, joinInvite, 'joiner-compare-words');
    await shot(sam, joinInvite, '04-joiner-fingerprint');
    assert(
      (await invite.getByLabel('Name for Sam').inputValue()) === 'Sam',
      'inviter name was not prefilled',
    );
    assert(
      (await joinInvite.getByLabel('Name for Ann').inputValue()) === 'Ann',
      'joiner name was not prefilled',
    );
    assert(
      await button(invite, 'Confirm').isEnabled(),
      'inviter must be able to confirm the announced name',
    );
    assert(
      await button(joinInvite, 'Confirm').isEnabled(),
      'joiner must be able to confirm the announced name',
    );
    await type(sam, joinInvite.getByLabel('Name for Ann'), 'lead');
    await joinInvite.getByText('Choose a name other than you or lead').waitFor({ timeout });
    assert(
      await button(joinInvite, 'Confirm').isDisabled(),
      'reserved guest names must be refused',
    );
    await type(sam, joinInvite.getByLabel('Name for Ann'), 'Ann');
    await button(ann, 'Confirm').click();
    await invite.getByText('Waiting for the other person to confirm…').waitFor({ timeout });
    await shot(ann, invite, '05-waiting');
    await joinInvite.getByLabel('Name for Ann').click();
    await sam.keyboard.press('Enter');
    await shot(sam, joinInvite.getByText('Guest link connected.'), '06-confirmed');
    await visual(ann, invite.getByText('Guest link connected.'), 'invite-step-3-connected-done');
    await button(ann, 'Done').click();
    await button(sam, 'Done').click();
    const annGuest = links.getByRole('treeitem', { name: 'Sam, connected' });
    const samGuest = sam.getByRole('treeitem', { name: 'Ann, connected' });
    const annPage = ann.locator('.link-page');
    const samPage = sam.locator('.link-page');
    await shot(ann, annGuest, '07-guest-row');
    await visual(ann, annGuest, 'panel-person-connected');
    if (capture) {
      await search.click();
      await ann.keyboard.type('Sam');
      await visual(ann, annGuest, 'NX2_0_6-panel-search');
      await ann.keyboard.press('Escape');
    }
    await visibleAndOnscreen(ann, ann.getByRole('tab', { name: /Sam/ }));
    await visibleAndOnscreen(sam, sam.getByRole('tab', { name: /Ann/ }));
    await annGuest.hover();
    await button(annGuest, 'Sam actions').click();
    await shot(ann, ann.getByRole('menu'), '07-hover-menu');
    await visual(ann, ann.getByRole('menu'), 'NX2_0_4-person-row-menu');
    await ann.keyboard.press('Escape');
    await annGuest.click({ button: 'right' });
    await shot(ann, ann.getByRole('menu'), '07-context-menu');
    await ann.keyboard.press('Escape');
    await annGuest.press('Shift+F10');
    await shot(ann, ann.getByRole('menu'), '07-keyboard-menu');
    await ann.keyboard.press('Enter');
    await annPage.getByRole('heading', { name: 'Sam', exact: true }).waitFor({ timeout });

    phase('Set session access from the keyboard submenu and rename it for Sam');
    const work = join(userDataDir, 'work');
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, 'reply.png'), png);
    await tapMcp(ann);
    const agent = await openFake(ann, work);
    const { ok: named } = await annServer.call('sessions.mutate', {
      sessionId: agent.sessionId,
      mutation: { op: 'rename', name: 'Ann agent' },
    });
    assert(named, 'could not name the session');
    const card = ann.locator(`[data-agent-tree] .session[data-sessionid="${agent.sessionId}"]`);
    await visibleAndOnscreen(ann, card);
    if (capture) {
      await annGuest.click();
      const noAccess = button(annPage, 'Access to Ann agent: No access');
      await visual(ann, noAccess, 'NX2_1_1-person-no-access');
      const hintHome = join(userDataDir, 'home');
      const hintSpace = await annServer.call('projects.create', { name: 'Workspace' });
      const hintedSession = await openSession(ann, {
        path: hintHome,
        agentId: defaultShellAgent(),
        projectId: hintSpace.id,
      });
      await annGuest.click();
      await visual(
        ann,
        annPage.getByText('Reads messages only when it checks'),
        'person-row-hints',
      );
      await annServer.call('sessions.remove', { sessionId: hintedSession });
      await annGuest.click();
      await noAccess.click();
      await visual(ann, ann.getByRole('menu'), 'NX2_1_2-person-level-menu');
      await ann.keyboard.press('Escape');
    }
    await card.press('Shift+F10');
    const accessMenu = ann.getByRole('menuitem', { name: 'Access for Sam', exact: true });
    await shot(ann, accessMenu, '08-access-submenu-parent');
    await accessMenu.click();
    const canMessage = ann.getByRole('menuitemradio', { name: /^Can message/ });
    await shot(ann, canMessage, '08-access-submenu');
    await visual(ann, canMessage, 'session-access-submenu');
    await canMessage.click();

    await annGuest.click();
    await button(annPage, 'Access to Ann agent: Can message').waitFor({ timeout });
    await visual(ann, annPage, 'NX2_1_3-person-one-session');
    await button(annPage, 'Actions for Ann agent').click();
    const rename = ann.getByRole('menuitem', { name: 'Rename for Sam…' });
    await shot(ann, rename, '09-rename-menu');
    await visual(ann, rename, 'session-rename-menu');
    await rename.click();
    const label = annPage.getByRole('textbox', { name: 'Rename for Sam' });
    await type(ann, label, 'Image maker');
    await visual(ann, label, 'session-rename-for');
    await ann.keyboard.press('Enter');
    await samPage.getByText('Image maker', { exact: true }).waitFor({ timeout });
    await visual(sam, samPage.getByText('Image maker', { exact: true }), 'NX2_1_6-person-from');
    if (capture) {
      await button(annPage, 'Access to Ann agent: Can message').click();
      await ann.getByRole('menuitemradio', { name: /^Can give tasks/ }).click();
      await visual(sam, samPage.getByText('takes tasks', { exact: true }), 'person-takes-tasks');
      await button(annPage, 'Access to Ann agent: Can give tasks').click();
      await canMessage.click();
    }

    phase('Confirm whole-space access and follow later sessions and moves');
    const { id: spaceId } = await annServer.call('projects.create', { name: 'Shared work' });
    if (capture) {
      const partial = [];
      for (const name of ['Sketch', 'Draft', 'Outline', 'Notes', 'Archive']) {
        const { sessionId } = await openFake(ann, work, { projectId: spaceId });
        partial.push(sessionId);
        await annServer.call('sessions.mutate', {
          sessionId,
          mutation: { op: 'rename', name },
        });
      }
      await annGuest.click();
      for (const name of ['Sketch', 'Draft']) {
        await button(annPage, `Access to ${name}: No access`).click();
        await canMessage.click();
      }
      await visual(ann, annPage.getByText('2 of 5', { exact: true }), 'person-partial-space');
      await card.locator('.session__select').click();
      await annGuest.press('Enter');
      for (const sessionId of partial) await annServer.call('sessions.remove', { sessionId });
    }
    const spaceControl = button(annPage, 'Access to Shared work: No access');
    await spaceControl.press('Enter');
    await shot(ann, ann.getByRole('menu'), '09-space-menu');
    await ann.keyboard.press('ArrowDown');
    await ann.keyboard.press('Enter');
    const grant = ann.getByRole('alertdialog', {
      name: 'Give Sam the whole “Shared work” space?',
    });
    await shot(ann, grant, '09-space-confirm');
    await visual(ann, grant, 'NX2_1_4-person-whole-space-confirm');
    assert(
      await button(grant, 'Cancel').evaluate((el) => document.activeElement === el),
      'Cancel did not receive focus',
    );
    await ann.keyboard.press('Enter');
    await spaceControl.click();
    await canMessage.click();
    await button(grant, 'Give access').click();
    await annPage.getByText('whole space, new sessions too', { exact: true }).waitFor({ timeout });

    await ann.locator(`[data-space-id="${spaceId}"]`).click({ button: 'right' });
    await ann.getByRole('menuitem', { name: 'New agent in space', exact: true }).click();
    const newSession = ann.getByRole('dialog', { name: 'New session', exact: true });
    const fakeLauncher = newSession.getByRole('radio', { name: 'Fake MCP', exact: true });
    if (await fakeLauncher.isVisible()) {
      await fakeLauncher.click();
    } else {
      await button(newSession, 'More').click();
      await ann.getByRole('menuitemradio', { name: /Fake MCP/ }).click();
    }
    if (!(await newSession.locator('.ns-folder--home').isVisible())) {
      await newSession.getByRole('button', { name: 'Add folder…', exact: true }).click();
      await ann
        .getByRole('menuitem')
        .filter({ has: ann.getByText('work', { exact: true }) })
        .click();
    }
    await button(newSession, 'Start session').click();
    const placement = ann.getByRole('alertdialog', { name: 'Start in “Shared work”?' });
    await placement
      .getByText('Sam will be able to message it.', { exact: true })
      .waitFor({ timeout });
    const sessionInSpace = async () =>
      (await annServer.call('events.subscribe')).sessions.find((s) => s.projectId === spaceId);
    assert(!(await sessionInSpace()), 'the session started before placement was confirmed');
    await button(placement, 'Start session').click();
    const late = await pollUntil(sessionInSpace, timeout);
    assert(late, 'the confirmed start did not create a session in Shared work');
    assert(
      (
        await annServer.call('sessions.mutate', {
          sessionId: late.id,
          mutation: { op: 'rename', name: 'Late agent' },
        })
      ).ok,
      'could not name the late session',
    );
    await samPage.getByText('Late agent', { exact: true }).waitFor({ timeout });
    await annGuest.click();
    const inherited = annPage.getByText('Can message · from space', { exact: true });
    await shot(ann, inherited, '09-inherited-access');
    await visual(ann, inherited, 'NX2_1_5-person-space-granted');
    await button(annPage, 'Actions for Late agent').click();
    await ann.getByRole('menuitem', { name: 'Access to Late agent', exact: true }).click();
    const none = ann.getByRole('menuitemradio', { name: 'No access', exact: true });
    await shot(ann, none, '09-session-menu');
    await none.click();
    await samPage.getByText('Late agent', { exact: true }).waitFor({ state: 'hidden', timeout });
    await button(annPage, 'Access to Late agent: No access').click();
    await ann.getByRole('menuitemradio', { name: 'Same as space' }).click();
    await samPage.getByText('Late agent', { exact: true }).waitFor({ timeout });
    await moveViaPicker(ann, late.id, 'No space');
    await samPage.getByText('Late agent', { exact: true }).waitFor({ state: 'hidden', timeout });

    await moveViaPicker(ann, late.id, 'Shared work');
    const move = ann.getByRole('alertdialog', { name: 'Move to “Shared work”?' });
    await shot(ann, move, '09-move-confirm');
    await visual(ann, move, 'move-into-granted-space-confirm');
    await button(move, 'Move').click();
    await samPage.getByText('Late agent', { exact: true }).waitFor({ timeout });

    if (capture) {
      await moveViaPicker(ann, late.id, 'No space');
      await moveViaPicker(ann, late.id, 'Shared work');
      await move.waitFor({ timeout });
      await annServer.call('sessions.remove', { sessionId: late.id });
      await button(move, 'Move').click();
      await visual(
        ann,
        ann.locator('.toast--error').filter({ hasText: "Couldn't move Late agent" }),
        'refusal-toast',
      );
    }

    if (capture) {
      // Keep unsolicited terminal output out of capture scenes.
      await card.locator('.session__name').click({ button: 'right' });
      await ann.getByRole('menuitem', { name: `Pause notices for ${agent.handle}` }).click();
    }
    phase('Compose as Sam, pick a binary file, and save the reply');
    await showRightView(sam, 'messages');
    await button(sam, 'New message').click();
    const compose = sam.getByRole('form', { name: 'New message' });
    await compose.getByText('Ann (the person)', { exact: true }).waitFor({ timeout });
    assert(!(await compose.innerText()).includes(annId), 'compose displayed the raw machine id');
    await visual(sam, compose, 'NXS2_05-messages-grouped-picker');
    await compose.locator('.mcpmsg-compose__recipient', { hasText: 'Image maker' }).click();
    await type(sam, compose.getByLabel('Subject'), 'Guest attachment round trip');
    await type(sam, compose.getByLabel('Message', { exact: true }), 'Please send a PNG back');
    const binaryPath = join(samProfile, 'request.bin');
    writeFileSync(binaryPath, payload);
    await patchMain(
      samApp.app,
      ({ dialog }, filename) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filename] });
      },
      binaryPath,
    );
    await button(compose, 'Attach files…').click();
    await shot(sam, compose.getByRole('list', { name: 'Attached files' }), '10-compose-files');
    const readArgs = { unread_only: false };
    const before = records(agent.sessionId, 'RESULT').length;
    if (!capture) {
      // Keep Ann's draft in the prompt across Sam's send so the notice gate must respect it.
      await card.locator('.session__select').click();
      const command = `call read_inbox ${JSON.stringify(readArgs)}`;
      await keys(ann, agent.sessionId, command);
      await waitForOutput(ann, agent.sessionId, command, 1);
    }
    await button(sam, 'Send').click();
    await compose.waitFor({ state: 'hidden', timeout });

    let message;
    let received;
    try {
      let preparedInbox;
      if (!capture) {
        await keys(ann, agent.sessionId, '\r');
        preparedInbox = await resultAfter(agent.sessionId, before, timeout);
        assert(preparedInbox, 'Ann did not get a result from her drafted inbox command');
      }
      received = await until(async () => {
        const inbox =
          preparedInbox ?? (await callTool(ann, agent.sessionId, 'read_inbox', readArgs));
        preparedInbox = undefined;
        message = inbox.messages?.find((item) => item.body.includes('Please send a PNG back'));
        return Boolean(message);
      }, timeout);
    } catch (error) {
      for (const kind of ['INPUT', 'CALL', 'INBOX', 'RESULT']) {
        log(`Ann fake ${kind} tail:`, JSON.stringify(records(agent.sessionId, kind).slice(-3)));
      }
      for (const [who, profile] of [
        ['Ann', userDataDir],
        ['Sam', samProfile],
      ]) {
        const file = join(profile, 'server.log');
        if (existsSync(file))
          log(`${who} server.log tail:\n`, readFileSync(file, 'utf8').slice(-8000));
      }
      throw error;
    }
    assert(received, 'Ann did not receive the composed guest message');
    const attachment = message.attachments.find((item) => item.name === 'request.bin');
    assert(attachment, 'Ann did not receive the binary attachment');
    const verified = await annServer.call('mcp.fromRenderer', {
      windowId: 0,
      message: {
        type: 'mcp:attachment:get',
        requestId: 1,
        messageId: message.message_id,
        attachmentId: attachment.attachment_id,
      },
    });
    assert(
      verified.reply?.result?.value?.base64 === payload.toString('base64'),
      'binary bytes changed',
    );

    const reply = await callTool(ann, agent.sessionId, 'send_message', {
      to: [`you@${samId}`],
      thread_id: message.thread_id,
      body: 'Here is the PNG',
      attachments: [{ path: 'reply.png' }],
    });
    assert(reply.recipients?.[0]?.status === 'queued', `reply: ${JSON.stringify(reply)}`);
    await sam.getByRole('option', { name: /Guest attachment round trip/ }).click({ timeout });
    const thread = sam.getByRole('log');
    await thread.waitFor({ timeout });
    assert(!(await thread.innerText()).includes(annId), 'thread displayed the raw machine id');
    await visual(sam, button(sam, 'Open attachment: reply.png'), 'NXS2_06-messages-thread-file');
    await button(sam, 'Open attachment: reply.png').click({ timeout });
    const preview = dialog(sam, 'reply.png');
    await button(preview, 'Save as…').waitFor({ timeout });
    await shot(sam, preview, '11-attachment-preview');

    const saved = join(samProfile, 'saved.png');
    await patchMain(
      samApp.app,
      ({ dialog }, destination) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: destination });
      },
      saved,
    );
    await button(sam, 'Save as…').click();
    assert(
      await until(() => {
        try {
          return readFileSync(saved).equals(png);
        } catch (error) {
          if (error.code === 'ENOENT') return false;
          throw error;
        }
      }, timeout),
      'Save as did not write an identical payload',
    );

    await button(preview, 'Close').click();

    if (process.platform === 'win32') {
      assert(
        readFileSync(`${saved}:Zone.Identifier`, 'utf8').includes('ZoneId=3'),
        'guest attachment is missing its Internet-zone marker',
      );
    }

    if (capture) {
      await withMachine?.(ann, annServer, visual);
      await annGuest.click();
      await withOffline?.(ann, samProfile, visual);
    }
    phase('Remove session access and revoke the link from its page');
    await annGuest.click();
    await button(annPage, 'Access to Ann agent: Can message').click();
    await ann.getByRole('menuitemradio', { name: 'No access', exact: true }).click();
    await samPage.getByText('Image maker', { exact: true }).waitFor({ state: 'hidden', timeout });
    await button(annPage, 'Actions for Sam').click();
    const removeMenu = ann.getByRole('menuitem', { name: 'Remove Sam…' });
    await shot(ann, removeMenu, '12-remove-menu');
    await removeMenu.click();
    const confirmation = ann.getByRole('alertdialog', { name: 'Remove Sam?' });
    await shot(ann, confirmation, '13-remove-confirmation');
    await visual(ann, confirmation, 'NXS3_04-remove-confirm');
    await button(confirmation, 'Remove Sam').click();
    await annGuest.waitFor({ state: 'hidden', timeout });
    await samGuest.waitFor({ state: 'hidden', timeout });
    const removed = sam.getByRole('treeitem', { name: 'Ann removed this connection' });
    await shot(sam, removed, '14-revoked-by-peer');
    await visual(sam, removed, 'panel-removed-by-them');
    await removed.press('Enter');
    await samPage.getByText('Ann removed this connection.', { exact: false }).waitFor({ timeout });
    await visual(
      sam,
      samPage.getByText('Ann removed this connection.', { exact: false }),
      'NXS3_05-removed-by-them',
    );
    await button(samPage, 'Forget Ann').click();

    await removed.waitFor({ state: 'hidden', timeout });
    log('Two profiles paired, transferred both payloads, and removed guest access');
  } finally {
    annServer?.close();
    samServer?.close();
    await samApp.cleanup();
  }
}
