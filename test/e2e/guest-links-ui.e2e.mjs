import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APP_VERSION } from './auto-resume-helpers.mjs';
import { c2Auth } from './c2-auth.mjs';
import { C2 } from './c2-peer.mjs';
import { callTool, fakeAgentProfile, openFake, tapMcp, until } from './conduit-mcp-helpers.mjs';
import {
  assert,
  launchApp,
  phase,
  pollUntil,
  profileDir,
  runScenario,
  showRightView,
} from './harness.mjs';
import { SERVER_PROTOCOL_GENERATION, teardownNames } from './harness-server-teardown.mjs';
import { moveViaPicker } from './sidebar-tree-helpers.mjs';

const scenario = 'guest-links-ui';
const timeout = 20_000;
const payload = Buffer.from([0, 255, 13, 128, 45]);
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/WioAAAAASUVORK5CYII=',
  'base64',
);

async function guestPort() {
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

function settings(dir) {
  writeFileSync(
    join(dir, 'settings.json'),
    JSON.stringify({ version: 1, settings: { conduitMcp: true } }),
  );
}

async function connect(dir) {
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

const annProfile = fakeAgentProfile('guest-links-ann');
const samProfile = profileDir('guest-links-sam');
settings(annProfile);
settings(samProfile);

await runScenario(
  scenario,
  async ({ app: annApp, page: ann, userDataDir, log }) => {
    const samApp = await launchApp({ userDataDir: samProfile, openFolder: false });
    const sam = samApp.page;
    let annServer;
    let samServer;
    try {
      annServer = await connect(userDataDir);
      samServer = await connect(samProfile);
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
      const search = button(links, 'Search links');
      await search.click();
      await ann.keyboard.type('missing');
      await links.getByText('No links match “missing”').waitFor({ timeout });
      await ann.keyboard.press('Escape');
      assert(
        await search.evaluate((el) => document.activeElement === el),
        'search did not regain focus',
      );
      await button(links, 'Links view').click();
      const viewMenu = ann.getByRole('menu', { name: 'Links view' });
      await shot(ann, viewMenu, '00-view-menu');
      await viewMenu.getByRole('menuitemradio', { name: 'Name', exact: true }).click();
      await viewMenu.getByRole('menuitemradio', { name: 'People', exact: true }).click();
      await viewMenu.getByRole('menuitem', { name: 'Reset', exact: true }).click();
      await ann.keyboard.press('Escape');

      const openNewLink = async (page, choice) => {
        await button(page, 'Add link').click();
        const choose = dialog(page, 'New link');
        await shot(page, choose, `00-new-link-${choice}`);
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
        .getByText('You have an invite waiting. Cancel it to join this one.')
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
      await invite.getByText('Trouble connecting?').click();
      await invite
        .getByText(`forward ports ${port} and ${port + 1}`, { exact: false })
        .waitFor({ timeout });
      await shot(ann, invite, '01-invite');
      await button(invite, 'Copy invite').click();
      await button(invite, 'Copied').waitFor({ timeout });
      const copiedInvite = await annApp.evaluate(({ clipboard }) => clipboard.readText());
      assert(
        copiedInvite.replaceAll('\r\n', '\n').startsWith(codeBlock),
        'Copy invite did not copy the address and words',
      );

      await ann.keyboard.press('Escape');
      await invite.waitFor({ state: 'hidden', timeout });
      await shot(ann, waiting, '01-pending');
      await waiting.press('Enter');
      assert((await inviteText.innerText()) === codeBlock, 'reopening changed the invite');

      await openNewLink(sam, 'I have an invite');
      const joinInvite = dialog(sam, 'Join an invite');
      await shot(sam, joinInvite, '02-join');
      const paste = joinInvite.getByLabel('Paste the invite they sent you');
      await paste.click();
      await sam.keyboard.type('missing code');
      await button(joinInvite, 'Join').click();
      await joinInvite
        .getByRole('alert')
        .getByText('That doesn’t look like a Conduit invite.', { exact: false })
        .waitFor({ timeout });
      await paste.click();
      await sam.keyboard.press('ControlOrMeta+a');
      // The two hidden Chromium instances can have separate clipboards under headless ozone.
      await samApp.app.evaluate(({ clipboard }, text) => clipboard.writeText(text), copiedInvite);
      await sam.keyboard.press('ControlOrMeta+v');
      await joinInvite.getByText(`Found ${address}`, { exact: false }).waitFor({ timeout });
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
      await button(ann, 'Done').click();
      await button(sam, 'Done').click();
      const annGuest = links.getByRole('treeitem', { name: 'Sam, connected' });
      const samGuest = sam.getByRole('treeitem', { name: 'Ann, connected' });
      const annPage = ann.locator('.link-page');
      const samPage = sam.locator('.link-page');
      await shot(ann, annGuest, '07-guest-row');
      await visibleAndOnscreen(ann, ann.getByRole('tab', { name: /Sam/ }));
      await visibleAndOnscreen(sam, sam.getByRole('tab', { name: /Ann/ }));
      await annGuest.hover();
      await button(annGuest, 'Sam actions').click();
      await shot(ann, ann.getByRole('menu'), '07-hover-menu');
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
      await card.press('Shift+F10');
      const accessMenu = ann.getByRole('menuitem', { name: 'Access for Sam', exact: true });
      await shot(ann, accessMenu, '08-access-submenu-parent');
      await accessMenu.click();
      const canMessage = ann.getByRole('menuitemradio', { name: /^Can message/ });
      await shot(ann, canMessage, '08-access-submenu');
      await canMessage.click();

      await annGuest.click();
      await button(annPage, 'Access to Ann agent: Can message').waitFor({ timeout });
      await button(annPage, 'Actions for Ann agent').click();
      const rename = ann.getByRole('menuitem', { name: 'Rename for Sam…' });
      await shot(ann, rename, '09-rename-menu');
      await rename.click();
      const label = annPage.getByRole('textbox', { name: 'Rename for Sam' });
      await type(ann, label, 'Image maker');
      await ann.keyboard.press('Enter');
      await samPage.getByText('Image maker', { exact: true }).waitFor({ timeout });

      phase('Confirm whole-space access and follow later sessions and moves');
      const { id: spaceId } = await annServer.call('projects.create', { name: 'Shared work' });
      const spaceControl = button(annPage, 'Access to Shared work: No access');
      await spaceControl.press('Enter');
      await shot(ann, ann.getByRole('menu'), '09-space-menu');
      await ann.keyboard.press('ArrowDown');
      await ann.keyboard.press('Enter');
      const grant = ann.getByRole('alertdialog', {
        name: 'Give Sam the whole “Shared work” space?',
      });
      await shot(ann, grant, '09-space-confirm');
      assert(
        await button(grant, 'Cancel').evaluate((el) => document.activeElement === el),
        'Cancel did not receive focus',
      );
      await ann.keyboard.press('Enter');
      await spaceControl.click();
      await canMessage.click();
      await button(grant, 'Give access').click();
      await annPage
        .getByText('whole space, new sessions too', { exact: true })
        .waitFor({ timeout });

      const late = await openFake(ann, work, { projectId: spaceId });
      assert(
        (
          await annServer.call('sessions.mutate', {
            sessionId: late.sessionId,
            mutation: { op: 'rename', name: 'Late agent' },
          })
        ).ok,
        'could not name the late session',
      );
      await samPage.getByText('Late agent', { exact: true }).waitFor({ timeout });
      await annGuest.click();
      const lateLevel = button(annPage, 'Access to Late agent: Can message');
      await lateLevel.click();
      const none = ann.getByRole('menuitemradio', { name: 'No access', exact: true });
      await shot(ann, none, '09-session-menu');
      await none.click();
      await samPage.getByText('Late agent', { exact: true }).waitFor({ state: 'hidden', timeout });
      await button(annPage, 'Access to Late agent: No access').click();
      await ann.getByRole('menuitemradio', { name: 'Same as space' }).click();
      await samPage.getByText('Late agent', { exact: true }).waitFor({ timeout });
      await moveViaPicker(ann, late.sessionId, 'No space');
      await samPage.getByText('Late agent', { exact: true }).waitFor({ state: 'hidden', timeout });

      await moveViaPicker(ann, late.sessionId, 'Shared work');
      const move = ann.getByRole('alertdialog', { name: 'Move to “Shared work”?' });
      await shot(ann, move, '09-move-confirm');
      await button(move, 'Move').click();
      await samPage.getByText('Late agent', { exact: true }).waitFor({ timeout });

      phase('Compose as Sam, pick a binary file, and save the reply');
      await showRightView(sam, 'messages');
      await button(sam, 'New message').click();
      const compose = sam.getByRole('form', { name: 'New message' });
      await compose.getByText('Ann (the person)', { exact: true }).waitFor({ timeout });
      assert(!(await compose.innerText()).includes(annId), 'compose displayed the raw machine id');
      await compose.locator('.mcpmsg-compose__recipient', { hasText: 'Image maker' }).click();
      await type(sam, compose.getByLabel('Subject'), 'Guest attachment round trip');
      await type(sam, compose.getByLabel('Message', { exact: true }), 'Please send a PNG back');
      const binaryPath = join(samProfile, 'request.bin');
      writeFileSync(binaryPath, payload);
      await samApp.app.evaluate(({ dialog }, filename) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filename] });
      }, binaryPath);
      await button(compose, 'Attach files…').click();
      await shot(sam, compose.getByRole('list', { name: 'Attached files' }), '10-compose-files');
      await button(sam, 'Send').click();
      await compose.waitFor({ state: 'hidden', timeout });

      let message;
      const received = await until(async () => {
        const inbox = await callTool(ann, agent.sessionId, 'read_inbox', { unread_only: false });
        message = inbox.messages?.find((item) => item.body.includes('Please send a PNG back'));
        return Boolean(message);
      }, timeout);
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
      await button(sam, 'Open attachment: reply.png').click({ timeout });
      const preview = dialog(sam, 'reply.png');
      await button(preview, 'Save as…').waitFor({ timeout });
      await shot(sam, preview, '11-attachment-preview');

      const saved = join(samProfile, 'saved.png');
      await samApp.app.evaluate(({ dialog }, destination) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: destination });
      }, saved);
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
      await button(confirmation, 'Remove Sam').click();
      await annGuest.waitFor({ state: 'hidden', timeout });
      await samGuest.waitFor({ state: 'hidden', timeout });
      const removed = sam.getByRole('treeitem', { name: 'Ann removed this connection' });
      await shot(sam, removed, '14-revoked-by-peer');
      await removed.press('Enter');
      await samPage
        .getByText('Ann removed this connection.', { exact: false })
        .waitFor({ timeout });
      await button(samPage, 'Forget Ann').click();
      await removed.waitFor({ state: 'hidden', timeout });
      log('Two profiles paired, transferred both payloads, and removed guest access');
    } finally {
      annServer?.close();
      samServer?.close();
      await samApp.cleanup();
    }
  },
  { userDataDir: annProfile, openFolder: false },
);
