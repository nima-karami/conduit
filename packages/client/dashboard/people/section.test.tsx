// @vitest-environment jsdom
import { act, useState } from 'react';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { loadEverything } from '../../on-demand';
import { peopleHarness } from '../../sharing/testing';
import { DashboardFrame } from '../../shell/dashboard-frame';
import type { DashboardPlace } from '../../shell/navigation';
import { DialogsContext, type Navigation, NavigationContext } from '../../shell/seams';
import { MACHINES, PEOPLE, SPACES } from '../network.fake';
import {
  createPeopleCloud,
  demoPeopleAnswers,
  demoRoles,
  GRANTS,
  HOME,
  peopleDirectory,
  ROLES,
} from './people.fake';
import { peopleSection } from './section';

const signInAgain = vi.hoisted(() => vi.fn(async () => ({ ok: true, value: undefined })));
vi.mock('../../shell/passkey', async (original) => ({
  ...(await original<typeof import('../../shell/passkey')>()),
  signInAgain,
}));

const page = peopleHarness();
beforeAll(loadEverything);
beforeEach(() => {
  sessionStorage.clear();
  signInAgain.mockResolvedValue({ ok: true, value: undefined });
  window.matchMedia = (query: string) =>
    ({
      matches: !query.includes('max-width'),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }) as unknown as MediaQueryList;
});

function Stage({ at }: { at: DashboardPlace }) {
  const [place, setPlace] = useState(at);
  const navigation: Navigation = {
    place,
    go: (to) => to.view === 'dashboard' && setPlace(to),
    back() {},
    forward() {},
  };
  return (
    <NavigationContext value={navigation}>
      <DialogsContext
        value={{
          newAgent() {},
          share() {},
          moveAgent: () => false,
          endWithUnsavedText: () => false,
        }}
      >
        <DashboardFrame
          place={place}
          shown
          tools={{ needsYou: null, you: null }}
          sections={[peopleSection]}
        />
      </DialogsContext>
    </NavigationContext>
  );
}
type Page = Extract<DashboardPlace, { section: 'people' }>['page'];
const show = (to?: Page, options: Parameters<typeof page.show>[1] = {}) =>
  page.show(<Stage at={{ view: 'dashboard', section: 'people', page: to }} />, options);
const rows = (selector: string) =>
  [...document.querySelectorAll(selector)].map((row) => row.textContent);
const sam = { person: PEOPLE.sam };
const [guest] = demoRoles.filter(({ id }) => id === ROLES.guest);
const asMember = { ...peopleDirectory, me: PEOPLE.sam };

it('lists everyone with their role, then the invites', async () => {
  await show();
  expect(rows('.people__row')).toEqual(['AAlexOwner', 'PPriyaReviewer', 'SSamMember']);
  expect(rows('.people__invite')).toEqual(['lee@example.comGuest · 6 days left']);
});

it('cancels an invite', async () => {
  const { asked } = await show();
  await page.press('Cancel the invite for lee@example.com');
  expect(asked.map(({ route }) => route)).toEqual(['DELETE networks/:id/invites/:invite']);
});

it('searches, and says when nothing matches', async () => {
  await show();
  await page.press('Search');
  await page.type('Search People', 'pri');
  expect(rows('.people__row')).toEqual(['PPriyaReviewer']);
  await page.type('Search People', 'zzz');
  expect(page.text()).toContain('Nothing matches');
  await page.press('Clear');
  expect(rows('.people__row')).toHaveLength(3);
});

it('shows both directions beside the list', async () => {
  await show(sam);
  expect(rows('.person__reach li')).toEqual([expect.stringContaining('shop')]);
  const shared = rows('.person__shares li');
  expect(shared[0]).toContain('Search index');
  expect(shared.slice(1)).toEqual([
    expect.stringContaining('Sam’s laptop'),
    expect.stringContaining('Sam’s server'),
  ]);
});

it('asks before a role that takes something away, and says what', async () => {
  const { asked } = await show(sam);
  await page.pick('Sam’s role', 'Guest');
  expect(page.text()).toContain('Change Sam’s role to Guest?');
  expect(page.text()).toContain('Sam loses: See everyone, Add machines, Suggest Library changes.');
  expect(page.text()).toContain(
    'Any machines Sam brought here leave, and others lose access to them.',
  );
  expect(asked).toEqual([]);
  await page.press('Change role');
  expect(asked).toEqual([
    {
      route: 'PATCH networks/:id/people/:person',
      params: { id: HOME, person: PEOPLE.sam },
      body: { role: ROLES.guest, revision: guest.revision },
    },
  ]);
});

const EFFECT = 'GET networks/:id/people/:person/effect';
it('counts the machines that leave and the people who lose them', async () => {
  const cloud = createPeopleCloud({ [EFFECT]: { machines: 2, people: 1 } });
  await show(sam, { cloud });
  await page.pick('Sam’s role', 'Guest');
  expect(page.text()).toContain(
    '2 machines Sam brought here leave, and 1 person loses access to them.',
  );
  await page.press('Cancel');
  await page.press('More');
  await page.press('Remove…');
  expect(page.text()).toContain(
    'Sam loses access at once. 2 machines Sam brought here leave, and 1 person loses access to them.',
  );
});

it('names no people when nobody else had the machines', async () => {
  const cloud = createPeopleCloud({ [EFFECT]: { machines: 1, people: 0 } });
  await show(sam, { cloud });
  await page.pick('Sam’s role', 'Guest');
  expect(page.text()).toContain('1 machine Sam brought here leaves.');
});

it('says why a role that asks nothing wasn’t given', async () => {
  const cloud = createPeopleCloud();
  cloud.refusals.set('PATCH networks/:id/people/:person', { ok: false, error: 'timeout' });
  await show(sam, { cloud });
  await page.pick('Sam’s role', 'Admin');
  expect(page.alert()).toBe('Can’t reach Conduit Cloud.');
});

it('says nothing of machines when none leave, and doesn’t wait for the count', async () => {
  const cloud = createPeopleCloud({ [EFFECT]: { machines: 0, people: 0 } });
  await show(sam, { cloud });
  await page.pick('Sam’s role', 'Guest');
  expect(page.text()).toContain('Sam loses: See everyone');
  expect(page.text()).not.toContain('brought here');
  await page.press('Cancel');
  cloud.refusals.set(EFFECT, { ok: false, error: 'timeout' });
  await page.press('More');
  await page.press('Remove…');
  expect(page.text()).toContain(
    'Any machines Sam brought here leave, and others lose access to them.',
  );
  expect(page.need('Remove').disabled).toBe(false);
});

it('a role changed while its question was open is asked about again, as it is now', async () => {
  const cloud = createPeopleCloud();
  cloud.refusals.set('PATCH networks/:id/people/:person', { ok: false, error: 'conflict' });
  const { asked } = await show(sam, { cloud });
  await page.pick('Sam’s role', 'Guest');
  cloud.answers['GET networks/:id/roles'] = demoRoles.map((one) =>
    one.id === ROLES.guest
      ? { ...one, revision: one.revision + 1, permissions: ['people.see-all'] }
      : one,
  );
  await page.press('Change role');
  expect(page.alert()).toContain('Guest was changed just now.');
  expect(page.text()).toContain('Sam loses: Add machines, Suggest Library changes.');
  cloud.refusals.clear();
  await page.press('Change role');
  expect(asked.map(({ body }) => body)).toEqual([
    { role: ROLES.guest, revision: guest.revision },
    { role: ROLES.guest, revision: guest.revision + 1 },
  ]);
  expect(page.get('Change role')).toBeUndefined();
});

it('a role that only gave more is asked about once it has changed', async () => {
  const cloud = createPeopleCloud();
  cloud.refusals.set('PATCH networks/:id/people/:person', { ok: false, error: 'conflict' });
  await show(sam, { cloud });
  await page.pick('Sam’s role', 'Admin');
  expect(page.text()).toContain('Change Sam’s role to Admin?');
  expect(page.text()).toContain('Admin was changed just now.');
});

it('says when a role lowers what is shared with them', async () => {
  await show(sam);
  await page.pick('Sam’s role', 'Reviewer');
  expect(page.text()).toContain('Access to what’s shared with Sam goes down to View at most.');
});

it('says that the invites of someone who no longer manages people are cancelled', async () => {
  const people = peopleDirectory.people.map((person) =>
    person.id === PEOPLE.sam
      ? { ...person, roles: [{ network: HOME, role: ROLES.admin }] }
      : person,
  );
  await show(sam, { directory: { ...peopleDirectory, people } });
  await page.pick('Sam’s role', 'Member');
  expect(page.text()).toContain('Invites Sam made are cancelled.');
});

it('a role that only gives more applies at once', async () => {
  const { asked } = await show({ person: PEOPLE.jo });
  await page.pick('Priya’s role', 'Member');
  expect(asked.map(({ body }) => body)).toEqual([{ role: ROLES.member, revision: 1 }]);
});

it('stops sharing from the page', async () => {
  const { asked } = await show(sam);
  await page.pick('Sam’s access to shop', 'Stop sharing');
  expect(asked).toEqual([
    { route: 'DELETE grants/:id', params: { id: GRANTS.shop }, body: undefined },
  ]);
});

it('has one row for what is shared through two networks, and ends all of it', async () => {
  const [shop, search] = demoPeopleAnswers['GET grants'] as { id: string }[];
  const other = '00000000-0000-4000-8000-000000000099';
  const twice = [shop, search].flatMap((grant) => [
    grant,
    { ...grant, id: `${grant.id} again`, network: other },
  ]);
  const cloud = createPeopleCloud({ 'GET grants': twice });
  const { asked } = await show(sam, { cloud });
  expect(rows('.person__reach li')).toHaveLength(1);
  expect(document.querySelectorAll('.person__give-up')).toHaveLength(1);
  await page.pick('Sam’s access to shop', 'Stop sharing');
  await act(async () => document.querySelector<HTMLElement>('.person__give-up')?.click());
  expect(asked.map(({ params }) => params)).toEqual([
    { id: GRANTS.shop },
    { id: `${GRANTS.shop} again` },
    { id: GRANTS.search },
    { id: `${GRANTS.search} again` },
  ]);
});

it('stays on the person and says why when they weren’t removed', async () => {
  const cloud = createPeopleCloud();
  cloud.refusals.set('DELETE networks/:id/people/:person', { ok: false, error: 'timeout' });
  await show(sam, { cloud });
  await page.press('More');
  await page.press('Remove…');
  await page.press('Remove');
  expect(page.text()).toContain('Can’t reach Conduit Cloud.');
  expect(page.text()).toContain('Remove Sam?');
});

it('says when an invite couldn’t be cancelled', async () => {
  const cloud = createPeopleCloud();
  cloud.refusals.set('DELETE networks/:id/invites/:invite', { ok: false, error: 'timeout' });
  await show(undefined, { cloud });
  await page.press('Cancel the invite for lee@example.com');
  expect(page.text()).toContain('Can’t reach Conduit Cloud.');
});

it('names Control before letting someone in only where the reader can name it', async () => {
  const [invite] = demoPeopleAnswers['GET networks/:id/invites'] as object[];
  const cloud = createPeopleCloud({
    'GET networks/:id/invites': [
      {
        ...invite,
        email: null,
        state: 'confirm',
        waiting: { id: 'kim', name: 'Kim', email: 'kim@example.com' },
        shares: [
          {
            on: { kind: 'session', machine: MACHINES.laptop, session: 'gone' },
            level: 'control',
            agentsToo: false,
          },
        ],
      },
    ],
  });
  await show(undefined, { cloud });
  await page.press('Let Kim in');
  expect(page.text()).toContain('kim@example.com');
  expect(page.text()).not.toContain('can do anything');
});

it('names no Control on a machine the reader can’t see', async () => {
  const [invite] = demoPeopleAnswers['GET networks/:id/invites'] as object[];
  const cloud = createPeopleCloud({
    'GET networks/:id/invites': [
      {
        ...invite,
        email: null,
        state: 'confirm',
        waiting: { id: 'kim', name: 'Kim', email: 'kim@example.com' },
        shares: [
          {
            on: { kind: 'session', machine: MACHINES.laptop, session: 'checkout' },
            level: 'control',
            agentsToo: false,
          },
        ],
      },
    ],
  });
  const directory = {
    ...peopleDirectory,
    machines: peopleDirectory.machines.filter(({ id }) => id !== MACHINES.laptop),
  };
  await show(undefined, { cloud, directory });
  await page.press('Let Kim in');
  expect(page.text()).toContain('kim@example.com');
  expect(page.text()).not.toContain('can do anything');
});

it('removing someone names what leaves with them', async () => {
  const { asked } = await show(sam);
  await page.press('More');
  await page.press('Remove…');
  expect(page.text()).toContain('Remove Sam?');
  expect(page.text()).toContain(
    'Sam loses access at once. Any machines Sam brought here leave, and others lose access to them.',
  );
  await page.press('Remove');
  expect(asked.map(({ route }) => route)).toEqual(['DELETE networks/:id/people/:person']);
});

it('a Member sees people and roles, and can’t manage either', async () => {
  const cloud = createPeopleCloud({ 'GET networks/:id/invites': [] });
  await show({ person: PEOPLE.jo }, { directory: asMember, cloud });
  for (const name of ['Invite', 'Priya’s role', 'More', 'Activity'])
    expect(page.get(name), name).toBeUndefined();
  expect(page.get('Roles')).toBeDefined();
});

it('roles: the ready-made ones are locked, and can be duplicated', async () => {
  const { asked } = await show('roles');
  expect(rows('.roles tbody tr').map((row) => row?.slice(0, 5))).toHaveLength(5);
  expect(page.get('Edit Owner')).toBeUndefined();
  await page.pick('More for Member', 'Duplicate');
  expect((page.need('Name') as unknown as HTMLInputElement).value).toBe('Member copy');
  await page.type('Name', 'Builder');
  await page.press('Create');
  expect(asked).toEqual([
    {
      route: 'POST networks/:id/roles',
      params: { id: HOME },
      body: {
        name: 'Builder',
        maxLevel: 'control-start',
        permissions: ['machines.bring', 'library.propose', 'people.see-all'],
      },
    },
  ]);
});

it('a stale role save shows the newer version', async () => {
  const cloud = createPeopleCloud();
  const newer = { ...demoRoles[4], name: 'Auditor', revision: 7 };
  cloud.refusals.set('PUT networks/:id/roles/:role', {
    ok: false,
    error: 'conflict',
    current: newer,
  });
  const { asked } = await show('roles', { cloud });
  await page.press('Edit Reviewer');
  await page.type('Name', 'Mine');
  await page.press('Save');
  expect(page.alert()).toBe('Someone else changed this role. This is their version.');
  expect((page.need('Name') as unknown as HTMLInputElement).value).toBe('Auditor');
  cloud.refusals.clear();
  await page.type('Name', 'Mine again');
  await page.press('Save');
  expect(asked.at(-1)?.body).toMatchObject({ name: 'Mine again', revision: 7 });
});

it('a used role needs a replacement before it goes', async () => {
  const { asked } = await show('roles');
  await page.pick('More for Reviewer', 'Delete…');
  expect(page.text()).toContain('1 person has it.');
  await page.press('Delete');
  expect(asked).toEqual([
    {
      route: 'DELETE networks/:id/roles/:role',
      params: { id: HOME, role: ROLES.reviewer },
      body: { replacement: ROLES.guest },
    },
  ]);
});

it('activity says who did what, and filters by person', async () => {
  await show('activity');
  expect(rows('.activity li')).toEqual([
    expect.stringContaining('Alex shared shop with Sam'),
    expect.stringContaining('Sam added Sam’s server'),
    expect.stringContaining('Priya joined as Reviewer'),
    expect.stringContaining('Alex changed the role Reviewer'),
    expect.stringContaining('Alex approved a Library change'),
  ]);
});

it('empty activity says so', async () => {
  await show('activity', { cloud: createPeopleCloud({ 'GET networks/:id/activity': [] }) });
  expect(page.text()).toContain('Nothing yet');
});

const suspended = (person: string, personName: string) => ({
  network: HOME,
  name: 'Alex’s network',
  owner: PEOPLE.alex,
  ownerName: 'Alex',
  person,
  personName,
  role: ROLES.member,
});
it('the owner confirms people after a restore, and can leave some out', async () => {
  const cloud = createPeopleCloud({
    'GET memberships/suspended': [suspended('one', 'Kim'), suspended('two', 'Noor')],
  });
  const { asked } = await show(undefined, { cloud });
  await page.press('Noor');
  await page.press('Confirm');
  expect(asked).toEqual([
    {
      route: 'POST networks/:id/confirm-members',
      params: { id: HOME },
      body: { people: ['one'] },
    },
  ]);
});

it('someone suspended sees whom they wait for', async () => {
  const cloud = createPeopleCloud({
    'GET memberships/suspended': [
      {
        ...suspended(PEOPLE.alex, 'Alex'),
        network: 'other',
        owner: 'kim',
        ownerName: 'Kim',
        name: 'Kim’s network',
      },
    ],
  });
  await show(undefined, { cloud });
  expect(page.text()).toContain('Kim’s networkWaiting for Kim');
  expect(page.get('Confirm')).toBeUndefined();
});

it('lets in whoever used a copied link, after the warning', async () => {
  const [invite] = demoPeopleAnswers['GET networks/:id/invites'] as object[];
  const cloud = createPeopleCloud({
    'GET networks/:id/invites': [
      {
        ...invite,
        id: 'link',
        email: null,
        state: 'confirm',
        waiting: { id: 'kim', name: 'Kim', email: 'kim@example.com' },
        shares: [
          {
            on: { kind: 'session', machine: MACHINES.laptop, session: 'checkout' },
            level: 'control',
            agentsToo: false,
          },
        ],
      },
    ],
  });
  const { asked } = await show(undefined, { cloud });
  await page.press('Let Kim in');
  expect(page.text()).toContain('kim@example.com');
  expect(page.text()).toContain('Kim can do anything you can on Laptop');
  await page.press('Let in');
  expect(asked[0]).toMatchObject({
    route: 'POST networks/:id/invites/:invite/confirm',
    body: { accept: true },
  });
});

it('shares something with the person who is open', async () => {
  const { asked } = await show(sam);
  await page.pick('Share something with Sam', 'infra');
  await page.press('Share');
  expect(asked[0].body).toMatchObject({ to: PEOPLE.sam, on: { kind: 'space', id: SPACES.infra } });
});

it('arrows move through the list', async () => {
  await show();
  const first = document.querySelector<HTMLElement>('.people__row');
  first?.focus();
  await act(async () => {
    first?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  });
  expect(document.activeElement?.textContent).toContain('Priya');
});

it('warns before someone who can view gets Control', async () => {
  const [shop] = demoPeopleAnswers['GET grants'] as object[];
  const on = { kind: 'session', machine: MACHINES.laptop, session: 'checkout' };
  const cloud = createPeopleCloud({ 'GET grants': [{ ...shop, on }] });
  const { asked } = await show(sam, { cloud });
  await page.pick('Sam’s access to Checkout refactor', 'Control');
  expect(page.text()).toContain('Give Sam control?');
  expect(asked).toEqual([]);
  await page.press('Give control');
  expect(asked[0].body).toMatchObject({ on, level: 'control' });
});

it('an old sign-in is asked for again before people are confirmed', async () => {
  const cloud = createPeopleCloud({ 'GET memberships/suspended': [suspended('one', 'Kim')] });
  cloud.refusals.set('POST networks/:id/confirm-members', { ok: false, error: 'no_access' });
  await show(undefined, { cloud });
  await page.press('Confirm');
  expect(page.text()).toContain('Sign in again?');
});

it('an Admin can’t manage the owner or another Admin', async () => {
  const people = peopleDirectory.people.map((person) =>
    person.id === PEOPLE.alex
      ? person
      : { ...person, roles: [{ network: HOME, role: ROLES.admin }] },
  );
  const directory = { ...asMember, people };
  for (const person of [PEOPLE.alex, PEOPLE.jo]) {
    await show({ person }, { directory });
    expect(page.get('More')).toBeUndefined();
  }
});

it('the owner reads why, and can remove someone instead of confirming them', async () => {
  const cloud = createPeopleCloud({ 'GET memberships/suspended': [suspended('one', 'Kim')] });
  const { asked } = await show(undefined, { cloud });
  expect(page.text()).toContain('Someone here may have been removed since the backup.');
  await page.press('Remove Kim');
  expect(page.text()).toContain('Remove Kim?');
  expect(asked).toEqual([]);
  await page.press('Remove');
  expect(asked).toEqual([
    {
      route: 'DELETE networks/:id/people/:person',
      params: { id: HOME, person: 'one' },
      body: undefined,
    },
  ]);
});

it('someone suspended can leave instead of waiting', async () => {
  const cloud = createPeopleCloud({
    'GET memberships/suspended': [
      { ...suspended(PEOPLE.alex, 'Alex'), network: 'other', name: 'Kim’s network' },
    ],
  });
  const { asked } = await show(undefined, { cloud });
  await page.press('Leave Kim’s network');
  expect(page.text()).toContain('Leave Kim’s network?');
  expect(page.text()).toContain('Access ends both ways.');
  expect(asked).toEqual([]);
  await page.press('Leave');
  expect(asked[0]).toMatchObject({ route: 'POST networks/:id/leave', params: { id: 'other' } });
});

const COPY = 'Copy a new link for lee@example.com. The old one stops working.';
it('copies a new link for a waiting invite', async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const url = 'https://conduit.example/invite/new';
  const cloud = createPeopleCloud({ 'POST networks/:id/invites/:invite/link': { url } });
  const { asked } = await show(undefined, { cloud });
  await page.press(COPY);
  expect(asked.map(({ route }) => route)).toEqual(['POST networks/:id/invites/:invite/link']);
  expect(writeText).toHaveBeenCalledWith(url);
  expect(page.get('Copied')).toBeDefined();
});

it('says when the new link couldn’t be made or copied', async () => {
  vi.stubGlobal('navigator', { clipboard: { writeText: () => Promise.reject(new Error('no')) } });
  const cloud = createPeopleCloud({
    'POST networks/:id/invites/:invite/link': { url: 'https://x' },
  });
  await show(undefined, { cloud });
  await page.press(COPY);
  expect(page.alert()).toBe('The link couldn’t be copied. Try again.');
  cloud.refusals.set('POST networks/:id/invites/:invite/link', { ok: false, error: 'no_access' });
  await page.press(COPY);
  expect(page.alert()).toBe('You can’t share everything this invite gives.');
});

it('the keyboard stays in the list when an invite or access is gone', async () => {
  const cloud = createPeopleCloud();
  await show(sam, { cloud });
  const cancel = 'Cancel the invite for lee@example.com';
  page.need(cancel).focus();
  cloud.answers['GET networks/:id/invites'] = [];
  await page.press(cancel);
  expect(page.get(cancel)).toBeUndefined();
  expect(document.activeElement).not.toBe(document.body);
  const giveUp = 'Give up access to Search index';
  page.need(giveUp).focus();
  cloud.answers['GET grants'] = [];
  await page.press(giveUp);
  expect(page.get(giveUp)).toBeUndefined();
  expect(document.activeElement).not.toBe(document.body);
});

it('Tab reaches the list when the person who is open is filtered out', async () => {
  await show(sam);
  await page.press('Search');
  await page.type('Search People', 'pri');
  const stops = [...document.querySelectorAll<HTMLElement>('.people__row')].map((r) => r.tabIndex);
  expect(stops).toEqual([0]);
});

it('a copy of a role starts with only what the reader may give', async () => {
  const mine = {
    ...demoRoles[1],
    id: 'keeper',
    name: 'Keeper',
    permissions: ['people.see-all', 'machines.bring', 'roles.manage'],
    maxLevel: 'view',
  };
  const people = peopleDirectory.people.map((person) =>
    person.id === PEOPLE.sam ? { ...person, roles: [{ network: HOME, role: 'keeper' }] } : person,
  );
  const cloud = createPeopleCloud({ 'GET networks/:id/roles': [...demoRoles, mine] });
  const { asked } = await show('roles', { directory: { ...asMember, people }, cloud });
  await page.pick('More for Member', 'Duplicate');
  await page.press('Create');
  expect(asked[0].body).toEqual({
    name: 'Member copy',
    maxLevel: 'view',
    permissions: ['machines.bring', 'people.see-all'],
  });
});

it('whoever was unticked stays unticked across the sign-in', async () => {
  const cloud = createPeopleCloud({
    'GET memberships/suspended': [suspended('one', 'Kim'), suspended('two', 'Lou')],
  });
  cloud.refusals.set('POST networks/:id/confirm-members', { ok: false, error: 'no_access' });
  await show(undefined, { cloud });
  await page.press('Kim');
  await page.press('Confirm');
  await page.press('Sign in');
  expect(signInAgain).toHaveBeenCalled();
  await page.show(null);
  await show(undefined, { cloud });
  expect((page.need('Kim') as unknown as HTMLInputElement).checked).toBe(false);
  expect((page.need('Lou') as unknown as HTMLInputElement).checked).toBe(true);
});

it('removing someone suspended doesn’t claim they have access now', async () => {
  const cloud = createPeopleCloud({ 'GET memberships/suspended': [suspended('one', 'Kim')] });
  await show(undefined, { cloud });
  await page.press('Remove Kim');
  expect(page.text()).toContain('Kim doesn’t get their access back.');
});

it('a Member’s keyboard stays in People once a hand-over was answered', async () => {
  const cloud = createPeopleCloud({
    'GET hand-overs': [{ network: HOME, name: 'Home', from: PEOPLE.alex, to: PEOPLE.sam, at: 1 }],
  });
  await show(undefined, { cloud, directory: asMember });
  page.need('Decline').focus();
  cloud.answers['GET hand-overs'] = [];
  await page.press('Decline');
  expect(document.activeElement).not.toBe(document.body);
});

it('a Guest who can’t see the owner still gets the offer at the top of People', async () => {
  const offer = { network: HOME, name: 'Studio', from: 'hidden', to: PEOPLE.sam, at: 1 };
  const cloud = createPeopleCloud({ 'GET hand-overs': [offer] });
  const people = asMember.people.filter(({ id }) => id !== PEOPLE.alex);
  const { asked } = await show(undefined, { cloud, directory: { ...asMember, people } });
  expect(page.text()).toContain('You’re offered Studio');
  await page.press('Accept');
  expect(asked[0]).toMatchObject({
    route: 'POST networks/:id/hand-over/answer',
    body: { accept: true },
  });
});

it('asks before an edit that takes something from the people who have the role', async () => {
  const { asked } = await show('roles');
  await page.press('Edit Reviewer');
  await page.press('Suggest Library changes');
  await page.press('Save');
  expect(page.text()).toContain('Save Reviewer?');
  expect(page.text()).toContain('1 person loses: Suggest Library changes.');
  expect(asked).toEqual([]);
  await page.press('Back');
  expect((page.need('Suggest Library changes') as unknown as HTMLInputElement).checked).toBe(false);
  await page.press('Save');
  await page.press('Save');
  expect(asked.map(({ route }) => route)).toEqual(['PUT networks/:id/roles/:role']);
});

it('an edit that is refused after the question says why in the form', async () => {
  const cloud = createPeopleCloud();
  cloud.refusals.set('PUT networks/:id/roles/:role', { ok: false, error: 'timeout' });
  await show('roles', { cloud });
  await page.press('Edit Reviewer');
  await page.press('Suggest Library changes');
  await page.press('Save');
  await page.press('Save');
  expect(page.alert()).toContain('Can’t reach Conduit Cloud.');
  expect(page.get('Name')).toBeDefined();
});

it('an edit that only gives more is saved at once', async () => {
  const { asked } = await show('roles');
  await page.press('Edit Reviewer');
  await page.press('Add machines');
  await page.press('Save');
  expect(asked).toHaveLength(1);
});

it('deleting a role says what the replacement takes away', async () => {
  await show('roles');
  await page.pick('More for Reviewer', 'Delete…');
  expect(page.text()).toContain('1 person loses: See everyone, Suggest Library changes.');
  await page.pick('Give them instead', 'Member');
  expect(page.text()).not.toContain('1 person loses');
});

it('a copied invite link is forgotten when the person signs out', async () => {
  const url = 'https://conduit.example/invite/token';
  const cloud = createPeopleCloud({ 'POST networks/:id/invites': { invite: { id: 'made' }, url } });
  vi.stubGlobal('navigator', {
    ...navigator,
    clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
  });
  await show(undefined, { cloud });
  await page.press('Invite');
  await page.press('Copy link');
  expect((page.need('Link') as unknown as HTMLInputElement).value).toBe(url);
  await show(undefined, { cloud, directory: null, status: 'signed-out' });
  await show(undefined, { cloud });
  expect(page.get('Link')).toBeUndefined();
});

const tabs = () => [...document.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent);
const chosen = () => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent;

it('has a tab for each of its pages, under one title', async () => {
  await show();
  expect(tabs()).toEqual(['People', 'Roles', 'Activity']);
  expect(chosen()).toBe('People');
  await page.press('Roles');
  expect(chosen()).toBe('Roles');
  expect(document.querySelector('h1')?.textContent).toBe('People');
});

it('has no Activity tab for someone who may not see it', async () => {
  await show(undefined, { directory: asMember });
  expect(tabs()).toEqual(['People', 'Roles']);
});

it('keeps its tabs beside one person, except on a phone', async () => {
  await show(sam);
  expect(chosen()).toBe('People');
  window.matchMedia = (query: string) =>
    ({
      matches: query.includes('max-width'),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }) as unknown as MediaQueryList;
  await show(sam);
  expect(tabs()).toEqual([]);
});
