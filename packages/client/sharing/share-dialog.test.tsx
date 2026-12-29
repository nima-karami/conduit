// @vitest-environment jsdom
import '../components/loading-dom.testing';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createFakeNetwork, MACHINES, PEOPLE, SPACES } from '../dashboard/network.fake';
import {
  createPeopleCloud,
  demoPeopleAnswers,
  GRANTS,
  HOME,
  peopleDirectory,
  ROLES,
} from '../dashboard/people/people.fake';
import { NetworkStoreContext } from '../shell/seams';
import { ShareDialog } from './share-dialog';

let root: Root;
const onClose = vi.fn();
const checkout = { kind: 'session', machine: MACHINES.laptop, session: 'checkout' } as const;
const text = () => document.body.textContent ?? '';
const byName = (name: string, role = 'button, [role=radio], [role=switch], [role=option]') =>
  [...document.querySelectorAll<HTMLButtonElement>(role)].find(
    (el) =>
      (el.getAttribute('aria-label') ??
        document.getElementById(el.getAttribute('aria-labelledby') ?? '')?.textContent ??
        el.textContent) === name,
  );
const press = (name: string) =>
  act(async () => {
    const target = byName(name);
    if (!target) throw new Error(`No ${name} in: ${text()}`);
    target.click();
  });
const field = () => {
  const input = document.querySelector<HTMLInputElement>('[role=combobox]');
  if (!input) throw new Error('No people field');
  return input;
};
async function show(
  on: Parameters<typeof ShareDialog>[0]['on'],
  cloud = createPeopleCloud(),
  over: Partial<Parameters<typeof ShareDialog>[0]> = {},
  directory = peopleDirectory,
) {
  const { store } = createFakeNetwork({ directory, cloud: cloud.cloud });
  await act(async () =>
    root.render(
      <NetworkStoreContext value={store}>
        <ShareDialog on={on} onClose={onClose} {...over} />
      </NetworkStoreContext>,
    ),
  );
  return cloud;
}
async function pick(name: string) {
  await act(async () => {
    field().dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  });
  await press(name);
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Element.prototype.scrollIntoView ??= () => {};
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.resetAllMocks();
});

it('says in the empty people field what goes in it', async () => {
  await show(checkout);
  expect(field().placeholder).toBe('Name or email');
});

it('gives View at once, and says which folder comes with it', async () => {
  const { asked } = await show(checkout, undefined, { folder: '~/work/shop' });
  expect(text()).toContain('Share Checkout refactor');
  expect(text()).toContain('~/work/shop');
  expect(byName('Share')?.disabled).toBe(true);
  await pick('Sam');
  await press('Share');
  expect(asked).toEqual([
    {
      route: 'PUT grants',
      params: undefined,
      body: { on: checkout, network: HOME, to: PEOPLE.sam, level: 'view', agentsToo: false },
    },
  ]);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('warns before Control, and Back keeps what was chosen', async () => {
  const { asked } = await show(checkout);
  await pick('Sam');
  await press('Control');
  await press('Sam’s agents too');
  await press('Share');
  expect(text()).toContain('Give Sam control?');
  expect(text()).toContain(
    'Sam can do anything you can on Laptop, and reach your other machines through this agent.',
  );
  expect(asked).toEqual([]);
  await press('Back');
  expect(byName('Control')?.getAttribute('aria-checked')).toBe('true');
  await press('Share');
  await press('Give control');
  expect(asked[0].body).toMatchObject({ level: 'control', agentsToo: true });
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('a level above the role’s highest is disabled with the reason', async () => {
  await show(checkout);
  await press('Control');
  await pick('Priya');
  const control = byName('Control');
  expect(control?.disabled).toBe(true);
  const reason = document.getElementById(control?.getAttribute('aria-describedby') ?? '');
  expect(reason?.textContent).toBe('Priya is a Reviewer, who can only view.');
  // What was picked before Priya can't stay picked.
  expect(byName('View')?.getAttribute('aria-checked')).toBe('true');
});

it('offers Start only on a machine', async () => {
  await show(checkout);
  expect(byName('Start')).toBeUndefined();
  await show({ kind: 'machine', id: MACHINES.laptop });
  expect(byName('Start')).toBeDefined();
});

it('a space is View only, and names what is in it', async () => {
  const { asked } = await show({ kind: 'space', id: SPACES.infra });
  for (const name of ['Deploy pipeline', 'Log cleanup', 'Docs site'])
    expect(text()).toContain(name);
  expect(text()).toContain('View only, now and what’s added later');
  expect(byName('Control')).toBeUndefined();
  await pick('Priya');
  await press('Share');
  expect(asked[0].body).toMatchObject({
    on: { kind: 'space', id: SPACES.infra },
    level: 'view',
    agentsToo: false,
  });
});

it('shows who has access already, and through which space', async () => {
  await show(checkout);
  const rows = [...document.querySelectorAll('.share__access li')].map((row) => row.textContent);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toContain('You');
  expect(rows[1]).toContain('Sam');
  expect(document.querySelector('[aria-label="Through shop"]')).not.toBeNull();
});

it('stops sharing from the list', async () => {
  const cloud = createPeopleCloud();
  await show({ kind: 'space', id: SPACES.shop }, cloud);
  await press('Sam’s access');
  await act(async () => byName('Stop sharing', '[role=menuitem]')?.click());
  expect(cloud.asked).toEqual([
    { route: 'DELETE grants/:id', params: { id: GRANTS.shop }, body: undefined },
  ]);
});

it('stays open and names who it failed for', async () => {
  const cloud = createPeopleCloud();
  cloud.refusals.set('PUT grants', { ok: false, error: 'timeout' });
  await show(checkout, cloud);
  await pick('Sam');
  await press('Share');
  expect(document.querySelector('[role=alert]')?.textContent).toBe(
    'Couldn’t share with Sam. Can’t reach Conduit Cloud.',
  );
  expect(onClose).not.toHaveBeenCalled();
});

it('finds people by typing, and Backspace takes the last one out', async () => {
  await show(checkout);
  const type = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        field(),
        value,
      );
      field().dispatchEvent(new Event('input', { bubbles: true }));
    });
  const key = (name: string) =>
    act(async () => {
      field().dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
    });
  await act(async () => field().focus());
  await type('pri');
  expect([...document.querySelectorAll('[role=option]')].map((o) => o.textContent)).toEqual([
    expect.stringContaining('Priya'),
  ]);
  await key('Enter');
  expect(byName('Remove Priya')).toBeDefined();
  await key('Backspace');
  expect(byName('Remove Priya')).toBeUndefined();
});

it('warns too when someone who can view gets Control', async () => {
  const direct = {
    ...(demoPeopleAnswers['GET grants'] as object[])[0],
    id: 'direct',
    on: checkout,
  };
  const { asked } = await show(checkout, createPeopleCloud({ 'GET grants': [direct] }));
  await press('Sam’s access');
  await act(async () => byName('Control', '[role=menuitem]')?.click());
  expect(text()).toContain('Give Sam control?');
  expect(asked).toEqual([]);
  await press('Give control');
  expect(asked[0].body).toMatchObject({ to: PEOPLE.sam, level: 'control' });
});

it('after a part failed, only the others are left to try again', async () => {
  const people = createPeopleCloud();
  const { cloud } = people;
  await show(checkout, {
    ...people,
    cloud: (route, request) =>
      (request.body as { to?: string } | undefined)?.to === PEOPLE.jo
        ? { ok: false, error: 'timeout' }
        : cloud(route, request),
  });
  await pick('Sam');
  await pick('Priya');
  await press('Share');
  expect(byName('Remove Sam')).toBeUndefined();
  expect(byName('Remove Priya')).toBeDefined();
});

it('the list follows a change at once', async () => {
  const people = createPeopleCloud();
  await show({ kind: 'space', id: SPACES.shop }, people);
  people.answers['GET grants'] = [];
  await press('Sam’s access');
  await act(async () => byName('Stop sharing', '[role=menuitem]')?.click());
  expect(byName('Sam’s access')).toBeUndefined();
});

const grantTo = (to: string, over: object) => ({
  ...(demoPeopleAnswers['GET grants'] as object[])[0],
  id: `to ${to}`,
  to,
  on: checkout,
  ...over,
});
const samControls = grantTo(PEOPLE.sam, { level: 'control', agentsToo: true });
const accessRows = () =>
  [...document.querySelectorAll('.share__access li')].map((row) => row.textContent);

it('sharing again starts from what they have, and changes nothing by itself', async () => {
  const { asked } = await show(checkout, createPeopleCloud({ 'GET grants': [samControls] }));
  await pick('Sam');
  expect(byName('Control')?.getAttribute('aria-checked')).toBe('true');
  expect(byName('Sam’s agents too')?.getAttribute('aria-checked')).toBe('true');
  await press('Share');
  expect(asked).toEqual([]);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('starts from what they have when the dialog opens with them', async () => {
  const cloud = createPeopleCloud({ 'GET grants': [samControls] });
  const { asked } = await show(checkout, cloud, { to: PEOPLE.sam });
  await press('View');
  await press('Share');
  expect(asked.map(({ body }) => body)).toEqual([
    { on: checkout, network: HOME, to: PEOPLE.sam, level: 'view', agentsToo: true },
  ]);
});

it('sharing with several people takes nothing from one who has more', async () => {
  const cloud = createPeopleCloud({ 'GET grants': [samControls] });
  const { asked } = await show(checkout, cloud);
  await pick('Sam');
  await pick('Priya');
  expect(byName('View')?.getAttribute('aria-checked')).toBe('true');
  await press('Share');
  expect(asked.map(({ body }) => body)).toEqual([
    { on: checkout, network: HOME, to: PEOPLE.jo, level: 'view', agentsToo: false },
  ]);
});

it('can’t share before it is known who has access, and says why', async () => {
  const cloud = createPeopleCloud();
  cloud.refusals.set('GET grants', { ok: false, error: 'timeout' });
  await show(checkout, cloud);
  await pick('Sam');
  expect(document.querySelector('[role=alert]')?.textContent).toBe('Can’t reach Conduit Cloud.');
  expect(byName('Share')?.disabled).toBe(true);
});

it('lists whoever has the whole machine, and whose agents may too', async () => {
  const cloud = createPeopleCloud({
    'GET grants': [
      grantTo(PEOPLE.sam, {
        on: { kind: 'machine', id: MACHINES.laptop },
        level: 'control-start',
        agentsToo: true,
      }),
    ],
  });
  await show(checkout, cloud);
  expect(accessRows().filter((row) => row?.includes('Sam'))).toHaveLength(1);
  expect(document.querySelector('[aria-label="Through Laptop"]')).not.toBeNull();
  expect(document.querySelector('.share__access [aria-label="Control"]')).not.toBeNull();
  expect(document.querySelector('.share__access [aria-label="Sam’s agents too"]')).not.toBeNull();
});

it('keeps “agents too” when the level changes, and doesn’t warn when it goes down', async () => {
  const { asked } = await show(checkout, createPeopleCloud({ 'GET grants': [samControls] }));
  await press('Sam’s access');
  await act(async () => byName('View', '[role=menuitem]')?.click());
  expect(asked[0].body).toMatchObject({ level: 'view', agentsToo: true });
});

const TEAM = '00000000-0000-4000-8000-000000000099';
/** Sam is a Reviewer at home and a Member of the team. */
const twoNetworks = {
  ...peopleDirectory,
  networks: [...peopleDirectory.networks, { id: TEAM, name: 'Team', owner: PEOPLE.alex }],
  people: peopleDirectory.people.map((person) =>
    person.id === PEOPLE.sam
      ? {
          ...person,
          roles: [
            { network: HOME, role: ROLES.reviewer },
            { network: TEAM, role: ROLES.member },
          ],
        }
      : person,
  ),
};

it('shares through the network whose role allows the most', async () => {
  const cloud = createPeopleCloud({ 'GET grants': [] });
  const { asked } = await show(checkout, cloud, {}, twoNetworks);
  await pick('Sam');
  await press('Control');
  await press('Share');
  await press('Give control');
  expect(asked.map(({ body }) => body)).toEqual([
    { on: checkout, network: TEAM, to: PEOPLE.sam, level: 'control', agentsToo: false },
  ]);
});

it('goes through another network only when the one it is in can’t give that much', async () => {
  const cloud = createPeopleCloud({ 'GET grants': [grantTo(PEOPLE.sam, { level: 'view' })] });
  const { asked } = await show(checkout, cloud, {}, twoNetworks);
  await pick('Sam');
  await press('Sam’s agents too');
  await press('Share');
  expect(asked[0].body).toMatchObject({ network: HOME, level: 'view', agentsToo: true });
});

it('tells people with the same name apart by their address', async () => {
  const directory = {
    ...peopleDirectory,
    people: peopleDirectory.people.map((person) => ({
      ...person,
      name: person.id === PEOPLE.jo ? 'Sam' : person.name,
    })),
  };
  await show(checkout, createPeopleCloud(), {}, directory);
  await pick('Sam, priya@example.com');
  expect(byName('Remove Sam, priya@example.com')).toBeDefined();
});

it('trying again sends exactly what failed, and lowers nobody', async () => {
  const samViews = grantTo(PEOPLE.sam, { level: 'control', agentsToo: false });
  const people = createPeopleCloud({ 'GET grants': [samViews] });
  let refused = true;
  const sent: unknown[] = [];
  await show(checkout, {
    ...people,
    cloud: (route, request) => {
      const body = request.body as { to?: string } | undefined;
      if (route === 'PUT grants') sent.push(body);
      return refused && body?.to === PEOPLE.sam
        ? { ok: false, error: 'timeout' }
        : people.cloud(route, request);
    },
  });
  await pick('Sam');
  await pick('Priya');
  await press('Their agents too');
  await press('Share');
  await press('Give control');
  const forSam = {
    on: checkout,
    network: HOME,
    to: PEOPLE.sam,
    level: 'control',
    agentsToo: true,
  };
  expect(sent).toContainEqual(forSam);
  expect(byName('Control')?.getAttribute('aria-checked')).toBe('true');
  refused = false;
  sent.length = 0;
  await press('Share');
  await press('Give control');
  expect(sent).toEqual([forSam]);
});

it('after a failure, what is chosen next is what is sent', async () => {
  const people = createPeopleCloud({ 'GET grants': [samControls] });
  people.refusals.set('PUT grants', { ok: false, error: 'timeout' });
  await show(checkout, people, { to: PEOPLE.sam });
  await press('View');
  await press('Share');
  people.refusals.delete('PUT grants');
  expect(byName('View')?.getAttribute('aria-checked')).toBe('true');
  await press('Sam’s agents too');
  await press('Share');
  expect(people.asked.at(-1)?.body).toMatchObject({ level: 'view', agentsToo: false });
});

it('trying again gives nobody more than was asked for them', async () => {
  const people = createPeopleCloud({ 'GET grants': [] });
  let refused = true;
  const sent: { to?: string }[] = [];
  const directory = {
    ...peopleDirectory,
    people: [
      ...peopleDirectory.people,
      ...peopleDirectory.people
        .filter(({ id }) => id === PEOPLE.sam)
        .map((sam) => ({ ...sam, id: '00000000-0000-4000-8000-000000000077', name: 'Kim' })),
    ],
  };
  await show(
    checkout,
    {
      ...people,
      cloud: (route, request) => {
        const body = request.body as { to?: string } | undefined;
        if (route === 'PUT grants' && body) sent.push(body);
        return refused && body?.to && body.to !== PEOPLE.jo
          ? { ok: false, error: 'timeout' }
          : people.cloud(route, request);
      },
    },
    {},
    directory,
  );
  await pick('Sam');
  await pick('Kim');
  await press('Control');
  // A Reviewer can only view, so View is what all three are asked to get.
  await pick('Priya');
  await press('Share');
  expect(sent.map((one) => (one as { level?: string }).level)).toEqual(['view', 'view', 'view']);
  refused = false;
  sent.length = 0;
  await press('Share');
  expect(sent.map((one) => (one as { level?: string }).level)).toEqual(['view', 'view']);
});

it('the warning names only those who get more', async () => {
  const cloud = createPeopleCloud({ 'GET grants': [samControls] });
  const directory = {
    ...peopleDirectory,
    people: peopleDirectory.people.map((person) =>
      person.id === PEOPLE.jo
        ? { ...person, roles: [{ network: HOME, role: ROLES.member }] }
        : person,
    ),
  };
  await show(checkout, cloud, {}, directory);
  await pick('Sam');
  await pick('Priya');
  await press('Control');
  await press('Share');
  expect(text()).toContain('Give Priya control?');
});

const inBoth = [
  grantTo(PEOPLE.sam, { id: 'team', network: TEAM, level: 'control', agentsToo: false }),
  grantTo(PEOPLE.sam, { id: 'home', level: 'view', agentsToo: true }),
];

it.each([
  ['the stronger first', inBoth],
  ['the stronger last', inBoth.toReversed()],
])('someone who has it through two networks has what either gives, %s', async (_, both) => {
  const cloud = createPeopleCloud({ 'GET grants': both });
  const { asked } = await show(checkout, cloud, {}, twoNetworks);
  await pick('Sam');
  expect(byName('Control')?.getAttribute('aria-checked')).toBe('true');
  expect(byName('Sam’s agents too')?.getAttribute('aria-checked')).toBe('true');
  await press('Share');
  expect(asked).toEqual([]);
});

it('takes the agents away wherever they have it from', async () => {
  const cloud = createPeopleCloud({ 'GET grants': inBoth });
  const { asked } = await show(checkout, cloud, {}, twoNetworks);
  await pick('Sam');
  await press('Sam’s agents too');
  await press('Share');
  expect(asked.map(({ body }) => body)).toEqual([
    { on: checkout, network: HOME, to: PEOPLE.sam, level: 'view', agentsToo: false },
  ]);
});

it('lowers every grant that gives more', async () => {
  const cloud = createPeopleCloud({ 'GET grants': inBoth });
  const { asked } = await show(checkout, cloud, {}, twoNetworks);
  await pick('Sam');
  await press('View');
  await press('Share');
  expect(asked.map(({ body }) => body)).toEqual([
    { on: checkout, network: TEAM, to: PEOPLE.sam, level: 'view', agentsToo: false },
  ]);
});

it('trying again for one person keeps the agents that sharing with several left them', async () => {
  const people = createPeopleCloud({
    'GET grants': [grantTo(PEOPLE.sam, { level: 'view', agentsToo: true })],
  });
  let refused = true;
  const sent: unknown[] = [];
  const directory = {
    ...peopleDirectory,
    people: peopleDirectory.people.map((person) =>
      person.id === PEOPLE.jo
        ? { ...person, roles: [{ network: HOME, role: ROLES.member }] }
        : person,
    ),
  };
  await show(
    checkout,
    {
      ...people,
      cloud: (route, request) => {
        const body = request.body as { to?: string } | undefined;
        if (route === 'PUT grants' && body?.to === PEOPLE.sam) sent.push(body);
        return refused && body?.to === PEOPLE.sam
          ? { ok: false, error: 'timeout' }
          : people.cloud(route, request);
      },
    },
    {},
    directory,
  );
  await pick('Sam');
  await pick('Priya');
  await press('Control');
  await press('Their agents too');
  await press('Their agents too');
  await press('Share');
  await press('Give control');
  refused = false;
  await press('Share');
  await press('Give control');
  expect(sent).toHaveLength(2);
  expect(sent[0]).toMatchObject({ level: 'control', agentsToo: true });
  expect(sent[1]).toEqual(sent[0]);
});

it('someone with two grants has one row, and Stop sharing ends both', async () => {
  const cloud = createPeopleCloud({ 'GET grants': inBoth });
  const { asked } = await show(checkout, cloud, {}, twoNetworks);
  expect(accessRows().filter((row) => row?.includes('Sam'))).toHaveLength(1);
  expect(byName('Sam’s access')?.textContent).toContain('Control');
  expect(document.querySelector('.share__access [aria-label="Sam’s agents: View"]')).not.toBeNull();
  await press('Sam’s access');
  await act(async () => byName('Stop sharing', '[role=menuitem]')?.click());
  expect(asked.map(({ route, params }) => [route, params])).toEqual([
    ['DELETE grants/:id', { id: 'team' }],
    ['DELETE grants/:id', { id: 'home' }],
  ]);
});

it('lowering someone with two grants in the list lowers both', async () => {
  const both = inBoth.map((grant) => ({ ...grant, level: 'control' }));
  const cloud = createPeopleCloud({ 'GET grants': both });
  const { asked } = await show(checkout, cloud, {}, twoNetworks);
  await press('Sam’s access');
  await act(async () => byName('View', '[role=menuitem]')?.click());
  expect(asked.map(({ body }) => body)).toEqual([
    { on: checkout, network: TEAM, to: PEOPLE.sam, level: 'view', agentsToo: false },
    { on: checkout, network: HOME, to: PEOPLE.sam, level: 'view', agentsToo: true },
  ]);
});

it('says so when only one of two grants could be ended', async () => {
  const people = createPeopleCloud({ 'GET grants': inBoth });
  await show(
    checkout,
    {
      ...people,
      cloud: (route, request) =>
        route === 'DELETE grants/:id' && request.params?.id === 'home'
          ? { ok: false, error: 'timeout' }
          : people.cloud(route, request),
    },
    {},
    twoNetworks,
  );
  await press('Sam’s access');
  await act(async () => byName('Stop sharing', '[role=menuitem]')?.click());
  expect(document.querySelector('[role=alert]')?.textContent).toBe('Can’t reach Conduit Cloud.');
});

it('raises one grant and takes from the other what isn’t wanted any more', async () => {
  const viaBoth = [
    grantTo(PEOPLE.sam, { id: 'home', level: 'view', agentsToo: true }),
    grantTo(PEOPLE.sam, { id: 'team', network: TEAM, level: 'view', agentsToo: false }),
  ];
  const cloud = createPeopleCloud({ 'GET grants': viaBoth });
  const { asked } = await show(checkout, cloud, {}, twoNetworks);
  await pick('Sam');
  await press('Control');
  await press('Sam’s agents too');
  await press('Share');
  await press('Give control');
  expect(asked.map(({ body }) => body)).toEqual([
    { on: checkout, network: HOME, to: PEOPLE.sam, level: 'view', agentsToo: false },
    { on: checkout, network: TEAM, to: PEOPLE.sam, level: 'control', agentsToo: false },
  ]);
});

it('after a failure for two, taking one out keeps what was asked for the other', async () => {
  const cloud = createPeopleCloud({
    'GET grants': [grantTo(PEOPLE.sam, { level: 'view', agentsToo: false })],
  });
  cloud.refusals.set('PUT grants', { ok: false, error: 'timeout' });
  const { asked } = await show(checkout, cloud);
  await pick('Sam');
  await pick('Priya');
  await press('Their agents too');
  await press('Share');
  await press('Remove Priya');
  expect(byName('Sam’s agents too')?.getAttribute('aria-checked')).toBe('true');
  asked.length = 0;
  await press('Share');
  expect(asked.map(({ body }) => body)).toEqual([
    { on: checkout, network: HOME, to: PEOPLE.sam, level: 'view', agentsToo: true },
  ]);
});

it('after a failure, someone else who is picked starts from what they have', async () => {
  const cloud = createPeopleCloud({ 'GET grants': [samControls] });
  cloud.refusals.set('PUT grants', { ok: false, error: 'timeout' });
  await show(checkout, cloud);
  await pick('Priya');
  await press('Share');
  await press('Remove Priya');
  await pick('Sam');
  expect(byName('Control')?.getAttribute('aria-checked')).toBe('true');
});

it('shows it when the agents can do less than their person, and can raise them', async () => {
  const cloud = createPeopleCloud({ 'GET grants': inBoth });
  const { asked } = await show(checkout, cloud, {}, twoNetworks);
  const agentsView = '[aria-label="Sam’s agents: View"]';
  expect(document.querySelector(`.share__access ${agentsView}`)).not.toBeNull();
  await pick('Sam');
  expect(document.querySelector(`.sharing__switch ${agentsView}`)).not.toBeNull();
  await press('Sam’s agents too');
  await press('Sam’s agents too');
  expect(document.querySelector(`.sharing__switch ${agentsView}`)).toBeNull();
  await press('Share');
  expect(text()).toContain('Give Sam control?');
  await press('Give control');
  expect(asked.map(({ body }) => body)).toEqual([
    { on: checkout, network: TEAM, to: PEOPLE.sam, level: 'control', agentsToo: true },
  ]);
});

it('raising a person doesn’t raise agents who could do less', async () => {
  const laptop = { kind: 'machine', id: MACHINES.laptop } as const;
  const cloud = createPeopleCloud({ 'GET grants': inBoth.map((one) => ({ ...one, on: laptop })) });
  const { asked } = await show(laptop, cloud, {}, twoNetworks);
  await press('Sam’s access');
  await act(async () => byName('Start', '[role=menuitem]')?.click());
  await press('Give control');
  expect(asked.map(({ body }) => body)).toEqual([
    { on: laptop, network: TEAM, to: PEOPLE.sam, level: 'control-start', agentsToo: false },
  ]);
});

it('raises access through the network whose role allows it', async () => {
  const cloud = createPeopleCloud({ 'GET grants': [grantTo(PEOPLE.sam, { level: 'view' })] });
  const { asked } = await show(checkout, cloud, {}, twoNetworks);
  await pick('Sam');
  await press('Control');
  await press('Share');
  await press('Give control');
  expect(asked.map(({ body }) => body)).toEqual([
    { on: checkout, network: TEAM, to: PEOPLE.sam, level: 'control', agentsToo: false },
  ]);
});

it('what is chosen after a failure counts more than what failed', async () => {
  const cloud = createPeopleCloud({
    'GET grants': [grantTo(PEOPLE.sam, { level: 'view', agentsToo: false })],
  });
  cloud.refusals.set('PUT grants', { ok: false, error: 'timeout' });
  const { asked } = await show(checkout, cloud);
  await pick('Sam');
  await pick('Priya');
  await press('Their agents too');
  await press('Share');
  await press('Their agents too');
  await press('Remove Priya');
  expect(byName('Sam’s agents too')?.getAttribute('aria-checked')).toBe('false');
  asked.length = 0;
  await press('Share');
  expect(asked).toEqual([]);
});
