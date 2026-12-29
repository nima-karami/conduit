// @vitest-environment jsdom
import '../components/loading-dom.testing';
import type { Directory } from '@conduit/protocol/network/directory';
import { beforeEach, expect, it, vi } from 'vitest';
import { MACHINES, PEOPLE } from '../dashboard/network.fake';
import { createPeopleCloud, HOME, peopleDirectory, ROLES } from '../dashboard/people/people.fake';
import { InvitePage, JoinNetwork } from './invite-page';
import { peopleHarness } from './testing';

const page = peopleHarness();
const open = vi.fn();
const preview = {
  network: 'Alex’s network',
  by: { name: 'Alex' },
  role: 'Member',
  shares: [{ name: 'Docs site', kind: 'session', level: 'view' }],
  expiresAt: Date.now() + 1e8,
};
const joined: Directory = { ...peopleDirectory, me: PEOPLE.sam };
const before: Directory = { ...joined, networks: [] };
const answers = {
  'GET invites/:token': preview,
  'GET directory': joined,
  'POST invites/:token/answer': { network: HOME, waiting: false },
};
const show = (cloud = createPeopleCloud(answers), directory: Directory | null = before) =>
  page.show(<JoinNetwork token="token" open={open} />, {
    cloud,
    directory,
    status: directory ? 'online' : 'signed-out',
  });

beforeEach(() => void open.mockReset());

it('signed out, shows what is shared and the ways in', async () => {
  await show(undefined, null);
  expect(page.text()).toBe(
    'Join Alex’s network?Docs siteContinue with GitHubContinue with GoogleDecline',
  );
  const link = page.need('Continue with GitHub') as unknown as HTMLAnchorElement;
  expect(link.getAttribute('href')).toBe('/v2/auth/github/start?return=%2Finvite%2Ftoken');
});

it('joins, then brings only the machines that were picked', async () => {
  const { asked } = await show();
  await page.press('Join');
  expect(page.text()).toContain('Bring your machines?');
  expect(page.need('Bring').disabled).toBe(true);
  await page.press('Sam’s server');
  await page.press('Bring');
  expect(asked).toEqual([
    {
      route: 'POST invites/:token/answer',
      params: { token: 'token' },
      body: { accept: true },
    },
    {
      route: 'POST networks/:id/machines',
      params: { id: HOME },
      body: { machines: [MACHINES.build] },
    },
  ]);
  expect(open).toHaveBeenCalledTimes(1);
});

it('doesn’t offer machines to a role that can’t bring any', async () => {
  const guest = {
    ...joined,
    people: joined.people.map((person) =>
      person.id === PEOPLE.sam
        ? { ...person, roles: [{ network: HOME, role: ROLES.guest }] }
        : person,
    ),
  };
  await show(createPeopleCloud({ ...answers, 'GET directory': guest }));
  await page.press('Join');
  expect(open).toHaveBeenCalledTimes(1);
});

it('someone already in the network keeps their machines there', async () => {
  const { asked } = await show(undefined, joined);
  await page.press('Join');
  expect(page.text()).toContain('You were already in Alex’s network');
  expect(asked).toHaveLength(1);
  await page.press('Open Conduit');
  expect(open).toHaveBeenCalledTimes(1);
});

it('waits for the inviter when a copied link gives Control', async () => {
  await show(
    createPeopleCloud({
      ...answers,
      'POST invites/:token/answer': { network: null, waiting: true },
    }),
  );
  await page.press('Join');
  expect(page.text()).toBe('Waiting for AlexYou’re in once Alex confirms it’s you.Open Conduit');
});

it('says when the invite is over, and when it is for another account', async () => {
  const over = createPeopleCloud(answers);
  over.refusals.set('GET invites/:token', { ok: false, error: 'expired' });
  await show(over);
  expect(page.text()).toBe('This invite can’t be used any moreAsk for a new one.Open Conduit');
  await page.press('Open Conduit');
  expect(open).toHaveBeenCalledTimes(1);

  const other = createPeopleCloud(answers);
  other.refusals.set('POST invites/:token/answer', { ok: false, error: 'no_access' });
  await show(other);
  await page.press('Join');
  expect(page.alert()).toBe('This invite is for another account.');
  expect(page.get('Use another account')).toBeDefined();
});

it('declines', async () => {
  const { asked } = await show(
    createPeopleCloud({
      ...answers,
      'POST invites/:token/answer': { network: null, waiting: false },
    }),
  );
  await page.press('Decline');
  expect(asked[0].body).toEqual({ accept: false });
  expect(page.text()).toBe('Nothing was joinedOpen Conduit');
});

it('declining signed out tells the Cloud nothing', async () => {
  const { asked } = await show(undefined, null);
  await page.press('Decline');
  expect(asked).toEqual([]);
  expect(page.text()).toBe('Nothing was joined');
});

it('someone whose join got no answer is in, not told that the invite is over', async () => {
  const cloud = createPeopleCloud(answers);
  cloud.refusals.set('POST invites/:token/answer', { ok: false, error: 'timeout' });
  await show(cloud);
  await page.press('Join');
  expect(page.alert()).toBe('Can’t reach Conduit Cloud.');
  // The Cloud had taken the first one, and says so when it is asked again.
  cloud.refusals.delete('POST invites/:token/answer');
  await page.press('Join');
  expect(page.text()).toContain('Bring your machines?');
});

it('an invite that ended before Join is over, whichever networks they are in', async () => {
  const cloud = createPeopleCloud(answers);
  cloud.refusals.set('POST invites/:token/answer', { ok: false, error: 'expired' });
  await show(cloud, joined);
  await page.press('Join');
  expect(page.text()).toContain('This invite can’t be used any more');
});

it('never takes another network of that name for the one just joined', async () => {
  const renamed = { ...joined, networks: [{ ...joined.networks[0], name: preview.network }] };
  const cloud = createPeopleCloud({ ...answers, 'GET directory': renamed });
  cloud.refusals.set('POST invites/:token/answer', { ok: false, error: 'expired' });
  // Offline until just now: there is no directory yet, but the person is in a network of this name.
  await page.show(<JoinNetwork token="token" open={open} />, {
    cloud,
    directory: null,
    status: 'offline',
  });
  await page.press('Join');
  expect(page.text()).toContain('This invite can’t be used any more');
  expect(page.text()).not.toContain('Bring your machines?');
});

it('doesn’t join before it knows which networks they are in', async () => {
  const cloud = createPeopleCloud(answers);
  cloud.refusals.set('GET directory', { ok: false, error: 'timeout' });
  await page.show(<JoinNetwork token="token" open={open} />, {
    cloud,
    directory: null,
    status: 'offline',
  });
  await page.press('Join');
  expect(page.alert()).toBe('Can’t reach Conduit Cloud.');
  expect(cloud.asked).toEqual([]);
  await page.press('Decline');
  expect(cloud.asked).toHaveLength(1);
});

it('a decline that had already arrived shows the invite as closed', async () => {
  const cloud = createPeopleCloud(answers);
  cloud.refusals.set('POST invites/:token/answer', { ok: false, error: 'timeout' });
  await show(cloud);
  await page.press('Decline');
  expect(page.alert()).toBe('Can’t reach Conduit Cloud.');
  cloud.refusals.set('POST invites/:token/answer', { ok: false, error: 'expired' });
  await page.press('Decline');
  expect(page.text()).toContain('This invite can’t be used any more');
  expect(page.alert()).toBe('');
});

it('an old copy of the directory never makes another network look joined', async () => {
  const cloud = createPeopleCloud({
    ...answers,
    'GET directory': { ...joined, networks: [{ ...joined.networks[0], name: preview.network }] },
  });
  cloud.refusals.set('POST invites/:token/answer', { ok: false, error: 'expired' });
  await show(cloud, before);
  await page.press('Join');
  expect(page.text()).toContain('This invite can’t be used any more');
  expect(page.text()).not.toContain('Bring your machines?');
});

it('offers only the person’s own machines', async () => {
  await show();
  await page.press('Join');
  const others = joined.machines.filter(({ owner }) => owner !== PEOPLE.sam);
  expect(others.length).toBeGreaterThan(0);
  for (const { name } of others) expect(page.get(name)).toBeUndefined();
});

it.each([
  ['online', 'Join', 'Bring your machines?'],
  ['signed-out', 'Decline', ''],
] as const)('%s, its secret address goes with the answer', async (status, answer, then) => {
  history.replaceState(null, '', '/invite/secret');
  const directory = status === 'online' ? before : null;
  await page.show(<InvitePage />, { cloud: createPeopleCloud(answers), directory, status });
  expect(location.pathname).toBe('/invite/secret');
  await page.press(answer);
  expect(page.text()).toContain(then);
  expect(location.pathname).toBe('/');
});

it('the way to a provider takes the place of the page that has the secret', async () => {
  await show(undefined, null);
  const link = page.need('Continue with GitHub');
  const click = (more: MouseEventInit) => {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...more });
    // Whatever the page leaves to the browser goes no further here.
    addEventListener('click', (e) => e.preventDefault(), { once: true });
    const ours = vi.spyOn(event, 'preventDefault');
    link.dispatchEvent(event);
    return ours.mock.calls.length;
  };
  expect(click({})).toBe(2);
  expect(click({ ctrlKey: true })).toBe(1);
});

it('no page that had the secret stays behind Back, whichever way the person goes', async () => {
  const replace = vi.fn();
  const goTo = (page: Location) =>
    vi.stubGlobal('location', { ...page, pathname: '/invite/token', replace, assign: vi.fn() });
  goTo(location);
  const other = createPeopleCloud(answers);
  other.refusals.set('POST invites/:token/answer', { ok: false, error: 'no_access' });
  await show(other);
  await page.press('Join');
  await page.press('Use another account');
  expect(replace).toHaveBeenLastCalledWith(
    expect.stringContaining('/sign-in?return=%2Finvite%2Ftoken'),
  );

  await page.show(<InvitePage />, { cloud: createPeopleCloud(answers), directory: joined });
  await page.press('Join');
  await page.press('Open Conduit');
  expect(replace).toHaveBeenLastCalledWith('/');
});
