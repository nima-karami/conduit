import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { enrollTestPasskey } from '../../../integration/engine/live-network-passkey.ts';
import { finishScenario, phase, pollUntil } from '../../harness.mjs';
import { callTool, startAgent } from '../../helpers/net-helpers.mjs';
import { assignProfileCas } from '../../helpers/permissions-policy-helpers.mjs';
import { twoEngineDirectory } from '../../helpers/two-engines.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

let code = 0;
try {
  await twoEngineDirectory(
    'library-conflict',
    async ({ cloud, owner, peer }) => {
      const docs = join(peer.work, 'docs');
      const notes = join(peer.work, 'notes');
      mkdirSync(docs);
      mkdirSync(notes);
      const local = join(docs, 'guide.md');
      const path = 'Team docs/Docs/guide.md';
      const skill = 'Team docs/Docs/code-review/SKILL.md';
      const oldSkill = '---\nname: code-review\ndescription: Review code.\n---\nReview the diff.';
      writeFileSync(local, 'The first synchronized copy.');
      mkdirSync(join(docs, 'code-review'));
      writeFileSync(join(docs, 'code-review', 'SKILL.md'), oldSkill);
      writeFileSync(join(docs, 'draft.md'), 'A personal draft.');
      writeFileSync(join(notes, 'notes.md'), 'Review notes.');
      const collection = 'c-00000053';
      assert(
        (
          await peer.c2.call('library.save', {
            next: {
              rev: 0,
              collections: [
                {
                  id: collection,
                  name: 'Team docs',
                  sources: [
                    {
                      id: 's-00000031',
                      kind: 'folder',
                      name: 'Docs',
                      path: docs,
                      exclude: ['draft.md'],
                    },
                    { id: 's-00000032', kind: 'folder', name: 'Notes', path: notes, exclude: [] },
                  ],
                },
              ],
              roleCollections: { lead: [collection], worker: [collection] },
            },
          })
        ).ok,
      );
      const cookie = cloud.signIn(owner.id);
      async function request(method, path, body, session = cookie) {
        const response = await fetch(`${cloud.origin}/v2/${path}`, {
          method,
          headers: { cookie: session, origin: cloud.origin, 'content-type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const answer = await response.json();
        assert(answer.ok, `${method} ${path} returned ${answer.error}`);
        return answer.value;
      }
      const library = (method, path, body) =>
        request(method, `library/${owner.network}/${path}`, body);
      const key = await enrollTestPasskey(cloud.origin, cookie);

      await webAccount(
        'library-conflict-window',
        async ({ page, account, login }) => {
          const cdp = await page.context().newCDPSession(page);
          await cdp.send('WebAuthn.enable');
          const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
            options: {
              protocol: 'ctap2',
              transport: 'internal',
              hasResidentKey: true,
              hasUserVerification: true,
              isUserVerified: true,
              automaticPresenceSimulation: true,
            },
          });
          try {
            await login();
            const region = await account();
            await region.getByRole('button', { name: 'Passkey', exact: true }).click();
            const registered = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
            assert(
              registered.credentials.length === 1 ||
                (await pollUntil(async () => {
                  return (
                    (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials
                      .length === 1
                  );
                }, 15_000)),
              'The browser test passkey was not enrolled',
            );
            await page.keyboard.press('Escape');
            const nav = page.getByRole('navigation', { name: 'Dashboard' });
            const openLibrary = () =>
              nav
                .getByRole('button', { name: /^Library(?:\s|$)/ })
                .first()
                .click();
            await openLibrary();

            phase('review and connect the two existing Library folders');
            await page.getByRole('button', { name: 'Add Team docs to Library' }).click();
            const preview = page.getByRole('dialog', { name: /^Add Team docs/ });
            await preview.locator('summary').filter({ hasText: '2 notes' }).click();
            await visibleBox(
              page,
              preview.getByText('Team docs/Docs/guide.md', { exact: true }),
              'Guide in preview',
            );
            await visibleBox(
              page,
              preview.getByText('Team docs/Notes/notes.md', { exact: true }),
              'Notes in preview',
            );
            await visibleBox(
              page,
              preview.getByText('Team docs/Docs/draft.md', { exact: true }),
              'Excluded file in preview',
            );
            assert.deepEqual(await library('GET', 'collections'), []);
            await preview.getByRole('button', { name: 'Add to Library', exact: true }).click();
            await page.getByRole('button', { name: 'guide.md', exact: true }).waitFor();
            await page.getByRole('button', { name: 'notes.md', exact: true }).waitFor();
            const initial = await library('GET', 'current');
            assert(initial?.n);
            const collections = await library('GET', 'collections');
            assert.deepEqual(collections[0].agentRoles, ['lead', 'worker']);
            const tree = await library('GET', `versions/${initial.n}/tree`);
            const previous = tree.find((file) => file.path === path)?.oid;
            assert(previous);
            assert.equal(
              tree.some((file) => file.path.endsWith('/draft.md')),
              false,
            );

            phase('make simultaneous local and published edits');
            writeFileSync(local, 'My unpublished local edit.');
            const published = 'A different approved edit.';
            const change = await library('POST', 'changes', {
              id: randomUUID(),
              base: initial.n,
              reason: 'Approve the edit from the other copy',
              files: [{ kind: 'put', path, previous, content: { text: published } }],
            });
            const options = await library('POST', `changes/${change.id}/approve-options`, {});
            const version = await library('POST', `changes/${change.id}/approve`, {
              assertion: key.assertion(options.options),
            });
            const mine = page.getByRole('button', { name: 'Keep mine', exact: true });
            const theirs = page.getByRole('button', { name: 'Use Library', exact: true });
            await mine.waitFor({ timeout: 50_000 });
            await visibleBox(page, theirs, 'Both choices in the folder conflict');
            assert.equal(readFileSync(local, 'utf8'), 'My unpublished local edit.');
            assert.deepEqual(
              await library('GET', `versions/${version.n}/file?path=${encodeURIComponent(path)}`),
              {
                text: published,
              },
            );

            phase('open the comparison from the name by mouse and by keyboard');
            const name = page.locator('.lib-conflict-row').getByRole('button', {
              name: 'guide.md',
              exact: true,
            });
            const line = (kind, text) =>
              page.locator(`.lib-reader .lib-diff [data-kind=${kind}]`).filter({ hasText: text });
            const mineLine = line('del', 'My unpublished local edit.');
            const libraryLine = line('add', published);
            await name.click();
            await visibleBox(page, mineLine, 'This machine’s side');
            await visibleBox(page, libraryLine, 'The Library’s side');
            await page.getByRole('button', { name: 'notes.md', exact: true }).click();
            await mineLine.waitFor({ state: 'hidden' });
            await name.focus();
            await page.keyboard.press('Enter');
            await visibleBox(page, libraryLine, 'The comparison opened by keyboard');
            await visibleBox(page, mine, 'Keep mine beside the comparison');
            await visibleBox(page, theirs, 'Use Library beside the comparison');

            phase('capture the connected-folder conflict');
            const captures = process.env.CONDUIT_LIBRARY_CAPTURES;
            if (captures) {
              mkdirSync(captures, { recursive: true });
              await page.screenshot({ path: join(captures, 'library-conflict.png') });
            }

            phase('choose the Library version');
            await theirs.click();
            assert(await pollUntil(() => readFileSync(local, 'utf8') === published, 20_000));
            await theirs.waitFor({ state: 'hidden' });

            phase('review an agent’s skill proposal from Needs you');
            const agent = await startAgent(peer);
            const role = await assignProfileCas(
              peer.c2,
              { kind: 'session', sessionId: agent.sessionId },
              'lead',
              { claimSessions: true },
            );
            assert(role.reply?.result?.ok);
            const readSkill = () =>
              callTool(peer, agent, 'read_library', { network: owner.network, path: skill });
            assert.equal((await readSkill()).text, oldSkill);
            const skillBefore = (await library('GET', `versions/${version.n}/tree`)).find(
              (file) => file.path === skill,
            )?.oid;
            assert(skillBefore);
            const requestId = randomUUID();
            const newSkill = `${oldSkill}\nName the lines affected.`;
            assert(
              (
                await callTool(peer, agent, 'submit_library_proposal', {
                  network: owner.network,
                  requestId,
                  reason: 'Clarify the code review',
                  version: version.n,
                  files: [
                    {
                      kind: 'put',
                      path: skill,
                      previous: skillBefore,
                      content: { text: newSkill },
                    },
                  ],
                })
              ).pending,
            );
            assert.equal((await readSkill()).text, oldSkill);
            phase('read the pending change as a member without approval permission');
            const reader = await cloud.person('Riley');
            const networkPath = `networks/${owner.network}`;
            const roleForReader = (await request('GET', `${networkPath}/roles`)).find(
              ({ name }) => name === 'Member',
            );
            assert(roleForReader && !roleForReader.permissions.includes('library.approve'));
            const invite = await request('POST', `${networkPath}/invites`, {
              role: roleForReader.id,
              email: 'riley@example.test',
              shares: [],
            });
            const token = new URL(invite.url).pathname.split('/').at(-1);
            assert(token);
            const joined = await request(
              'POST',
              `invites/${token}/answer`,
              { accept: true },
              cloud.signIn(reader.id),
            );
            assert.equal(joined.network, owner.network);
            const [shared] = await library('GET', 'collections');
            assert.equal(shared?.name, 'Team docs');
            await library('PUT', `collections/${shared.id}`, {
              ...shared,
              people: [...shared.people, { id: reader.id, level: 'read', agentsToo: false }],
              expected: shared,
            });
            const networkName = (await request('GET', 'account')).owned.find(
              ({ id }) => id === owner.network,
            )?.name;
            assert(networkName);
            await webAccount(
              'library-reader-window',
              async ({ page: readerPage, login: loginReader }) => {
                await loginReader();
                const readerNav = readerPage.getByRole('navigation', { name: 'Dashboard' });
                await readerNav
                  .getByRole('button', { name: /^Library(?:\s|$)/ })
                  .first()
                  .click();
                const section = readerPage.getByRole('region', { name: 'Library', exact: true });
                await section.getByRole('button', { name: 'More', exact: true }).click();
                await readerPage.getByRole('menu').getByText(networkName, { exact: true }).click();
                await readerNav.getByRole('button', { name: /^Changes(?:\s|$)/ }).click();
                await readerPage.getByRole('button', { name: /Clarify the code review/ }).click();
                await visibleBox(
                  readerPage,
                  readerPage.locator('.lib-diff [data-kind=add]').filter({
                    hasText: 'Name the lines affected.',
                  }),
                  'Skill review diff for a reader',
                );
                const approvalControls = readerPage.getByRole('button', {
                  name: /^(Approve|Decline)/,
                });
                assert.equal(await approvalControls.count(), 0);
              },
              cloud,
              reader.name,
            );
            const bell = page.getByRole('button', { name: /^Needs you, \d+$/ });
            await bell.click();
            const needs = page.getByRole('dialog', { name: 'Needs you' });
            await needs.getByRole('button', { name: 'code-review', exact: true }).click();
            await visibleBox(
              page,
              page
                .locator('.lib-diff [data-kind=add]')
                .filter({ hasText: 'Name the lines affected.' }),
              'Skill review diff',
            );
            await page.getByRole('button', { name: 'Approve', exact: true }).click();
            assert(await pollUntil(async () => (await readSkill()).text === newSkill, 20_000));

            phase('reject a Library upload one byte past the per-file limit');
            await openLibrary();
            const beforeUpload = await library('GET', 'changes');
            await page.getByRole('button', { name: 'Add', exact: true }).click();
            await page.getByRole('menuitem', { name: 'Upload', exact: true }).click();
            const upload = page.getByRole('dialog', { name: 'Upload', exact: true });
            await upload.getByLabel('Upload', { exact: true }).setInputFiles({
              name: 'field-notes.txt',
              mimeType: 'text/plain',
              buffer: Buffer.alloc(1024 * 1024 + 1, 0x61),
            });
            await upload.getByRole('button', { name: 'Propose', exact: true }).click();
            await visibleBox(
              page,
              upload.getByText('Files can be up to 1 MB.', { exact: true }),
              'Library upload size limit',
            );
            assert.deepEqual(await library('GET', 'changes'), beforeUpload);
            await page.keyboard.press('Escape');
            await upload.waitFor({ state: 'hidden' });
          } finally {
            await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });
            await cdp.detach();
          }
        },
        cloud,
      );
    },
    { createCloud: webCloud },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
