// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { MACHINES, PEOPLE } from '../dashboard/network.fake';
import { createPeopleCloud } from '../dashboard/people/people.fake';
import { AskForAccess } from './ask-access';
import { peopleHarness } from './testing';

const page = peopleHarness();
const on = { kind: 'machine', id: MACHINES.build } as const;

it('asks the owner once', async () => {
  const { asked } = await page.show(<AskForAccess on={on} />);
  await page.press('Ask for access');
  expect(asked).toEqual([{ route: 'POST access-requests', params: undefined, body: { on } }]);
});

it('while it waits, says so and can take it back', async () => {
  const cloud = createPeopleCloud({
    'GET access-requests': [{ id: 'mine', from: PEOPLE.alex, on, at: 1 }],
  });
  const { asked } = await page.show(<AskForAccess on={on} />, { cloud });
  expect(page.text()).toBe('Asked');
  await page.press('Cancel your request');
  expect(asked).toEqual([
    { route: 'DELETE access-requests/:id', params: { id: 'mine' }, body: undefined },
  ]);
});

it('someone else’s request for it isn’t mine', async () => {
  const cloud = createPeopleCloud({
    'GET access-requests': [{ id: 'theirs', from: PEOPLE.jo, on, at: 1 }],
  });
  await page.show(<AskForAccess on={on} />, { cloud });
  expect(page.get('Ask for access')).toBeDefined();
});

it('taking back a request that was answered meanwhile is no failure', async () => {
  const cloud = createPeopleCloud({
    'GET access-requests': [{ id: 'mine', from: PEOPLE.alex, on, at: 1 }],
  });
  cloud.refusals.set('DELETE access-requests/:id', { ok: false, error: 'no_access' });
  await page.show(<AskForAccess on={on} />, { cloud });
  cloud.answers['GET access-requests'] = [];
  await page.press('Cancel your request');
  expect(page.alert()).toBe('');
  expect(page.get('Ask for access')).toBeDefined();
});

it('says when asking was refused', async () => {
  const cloud = createPeopleCloud();
  cloud.refusals.set('POST access-requests', { ok: false, error: 'no_access' });
  await page.show(<AskForAccess on={on} />, { cloud });
  await page.press('Ask for access');
  expect(page.alert()).not.toBe('');
});

it('sends the requested Control level for a session', async () => {
  const session = { kind: 'session', machine: MACHINES.build, session: 'work' } as const;
  const { asked } = await page.show(
    <AskForAccess on={session} level="control" label="Ask for Control" />,
  );
  await page.press('Ask for Control');
  expect(asked).toEqual([
    { route: 'POST access-requests', params: undefined, body: { on: session, level: 'control' } },
  ]);
});
