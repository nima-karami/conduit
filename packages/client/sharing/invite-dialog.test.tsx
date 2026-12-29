// @vitest-environment jsdom
import '../components/loading-dom.testing';
import { expect, it, vi } from 'vitest';
import { MACHINES } from '../dashboard/network.fake';
import { createPeopleCloud, HOME, ROLES } from '../dashboard/people/people.fake';
import { InviteDialog } from './invite-dialog';
import { peopleHarness } from './testing';

const page = peopleHarness();
const onClose = vi.fn();
const docs = { kind: 'session', machine: MACHINES.mac, session: 'docs' };
const made = { invite: { id: 'made' }, url: 'https://conduit.example/invite/token', mailed: true };
const show = (cloud = createPeopleCloud({ 'POST networks/:id/invites': made })) =>
  page.show(<InviteDialog network={HOME} onClose={onClose} />, { cloud });

it('invites a Guest with nothing shared unless told otherwise', async () => {
  const { asked } = await show();
  expect(page.need('Send').disabled).toBe(true);
  await page.type('Email', 'lee@example.com');
  await page.press('Send');
  expect(asked).toEqual([
    {
      route: 'POST networks/:id/invites',
      params: { id: HOME },
      body: {
        id: expect.any(String),
        role: ROLES.guest,
        email: 'lee@example.com',
        shares: [],
      },
    },
  ]);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('offers only roles below the inviter’s own', async () => {
  await show();
  await page.press('Role');
  expect(page.get('Admin')).toBeDefined();
  expect(page.get('Owner')).toBeUndefined();
});

it('warns before an emailed invite gives Control', async () => {
  const { asked } = await show();
  await page.type('Email', 'lee@example.com');
  await page.pick('Share something', 'Docs site');
  await page.pick('Access to Docs site', 'Control');
  await page.press('Send');
  expect(page.text()).toContain(
    'lee@example.com can do anything you can on Mac, and reach your other machines through this agent.',
  );
  expect(asked).toEqual([]);
  await page.press('Give control');
  expect(asked[0].body).toMatchObject({
    shares: [{ on: docs, level: 'control', agentsToo: false }],
  });
});

it('says what someone invited into a space will see there', async () => {
  await show();
  expect(page.text()).not.toContain('View only, now and what’s added later');
  await page.pick('Share something', 'shop');
  const inside = document.querySelector('.sharing__inside');
  expect(inside?.textContent).toContain('Cart page');
  expect(inside?.textContent).toContain('View only, now and what’s added later');
});

it('lowers what a role can’t have, and says why it is off', async () => {
  const { asked } = await show();
  await page.pick('Share something', 'Docs site');
  await page.pick('Access to Docs site', 'Control');
  await page.pick('Role', 'Reviewer');
  await page.press('Access to Docs site');
  expect(page.text()).toContain('A Reviewer can only view.');
  await page.type('Email', 'lee@example.com');
  await page.press('Send');
  expect(asked[0].body).toMatchObject({ role: ROLES.reviewer, shares: [{ level: 'view' }] });
});

it('copies a link, and keeps it on screen in case the clipboard refused', async () => {
  const writeText = vi.fn().mockRejectedValue(new Error('denied'));
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  const { asked } = await show();
  await page.press('Copy link');
  expect(asked[0].body).toMatchObject({ email: null });
  expect(writeText).toHaveBeenCalledWith(made.url);
  expect((page.need('Link') as unknown as HTMLInputElement).value).toBe(made.url);
  expect(page.get('Send')).toBeUndefined();
});

it('hands over the link when the email wasn’t sent', async () => {
  await show(createPeopleCloud({ 'POST networks/:id/invites': { ...made, mailed: false } }));
  await page.type('Email', 'lee@example.com');
  await page.press('Send');
  expect(page.alert()).toContain('The email couldn’t be sent.');
  expect((page.need('Link') as unknown as HTMLInputElement).value).toBe(made.url);
  expect(onClose).not.toHaveBeenCalled();
});

it('stays open and says why it failed', async () => {
  const cloud = createPeopleCloud();
  cloud.refusals.set('POST networks/:id/invites', { ok: false, error: 'limit' });
  await show(cloud);
  await page.type('Email', 'lee@example.com');
  await page.press('Send');
  expect(page.alert()).toContain('There are too many invites already.');
  expect(onClose).not.toHaveBeenCalled();
});

it('a link made with an address typed is for that address, and asks before it gives Control', async () => {
  vi.stubGlobal('navigator', {
    ...navigator,
    clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
  });
  const { asked } = await show();
  await page.type('Email', 'lee@');
  expect(page.need('Copy link').disabled).toBe(true);
  await page.type('Email', 'lee@example.com');
  await page.pick('Share something', 'Docs site');
  await page.pick('Access to Docs site', 'Control');
  await page.press('Copy link');
  expect(asked).toEqual([]);
  await page.press('Give control');
  expect(asked[0].body).toMatchObject({ email: 'lee@example.com' });
  expect((page.need('Link') as unknown as HTMLInputElement).value).toBe(made.url);
  expect(onClose).not.toHaveBeenCalled();
});

it('sending again after no answer asks for the same invite, and a changed one for another', async () => {
  const cloud = createPeopleCloud({ 'POST networks/:id/invites': made });
  cloud.refusals.set('POST networks/:id/invites', { ok: false, error: 'timeout' });
  const { asked } = await show(cloud);
  await page.type('Email', 'lee@example.com');
  await page.press('Send');
  await page.press('Send');
  await page.type('Email', 'kim@example.com');
  await page.press('Send');
  const ids = asked.map(({ body }) => (body as { id: string }).id);
  expect(ids).toHaveLength(3);
  expect(ids[1]).toBe(ids[0]);
  expect(ids[2]).not.toBe(ids[0]);
});

it('after the invite it asked for was used up, sending again makes a new one', async () => {
  const cloud = createPeopleCloud({ 'POST networks/:id/invites': made });
  cloud.refusals.set('POST networks/:id/invites', { ok: false, error: 'expired' });
  const { asked } = await show(cloud);
  await page.type('Email', 'lee@example.com');
  await page.press('Send');
  await page.press('Send');
  const [first, second] = asked.map(({ body }) => (body as { id: string }).id);
  expect(second).toBeDefined();
  expect(second).not.toBe(first);
});
