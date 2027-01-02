// @vitest-environment jsdom
import '../components/loading-dom.testing';
import { act } from 'react';
import { expect, it } from 'vitest';
import { PEOPLE } from '../dashboard/network.fake';
import { createPeopleCloud, HOME, peopleDirectory } from '../dashboard/people/people.fake';
import { NetworkSettings } from './network-settings';
import { peopleHarness } from './testing';

const page = peopleHarness();
const offer = {
  network: HOME,
  name: 'Alex’s network',
  from: PEOPLE.alex,
  to: PEOPLE.sam,
  at: 1,
};
const asSam = { ...peopleDirectory, me: PEOPLE.sam };

it('the owner renames it', async () => {
  const { asked } = await page.show(<NetworkSettings />);
  expect(page.get('Save')).toBeUndefined();
  await page.type('Name', 'Studio');
  await act(async () =>
    page
      .need('Name')
      .dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      ),
  );
  expect(asked).toEqual([
    { route: 'PATCH networks/:id', params: { id: HOME }, body: { name: 'Studio' } },
  ]);
});

it('deletes only after its name was typed', async () => {
  const { asked } = await page.show(<NetworkSettings />);
  await page.press('Delete network…');
  expect(page.need('Delete').disabled).toBe(true);
  await page.type('Type “Alex’s network”', 'alex');
  expect(page.need('Delete').disabled).toBe(true);
  await page.type('Type “Alex’s network”', 'Alex’s network');
  await page.press('Delete');
  expect(asked).toEqual([
    { route: 'DELETE networks/:id', params: { id: HOME }, body: { name: 'Alex’s network' } },
  ]);
});

it('hands over to the person picked', async () => {
  const cloud = createPeopleCloud();
  const { asked } = await page.show(<NetworkSettings />, { cloud });
  await page.press('Hand over…');
  await page.type('People', 'sam');
  await page.press('Sam');
  expect(page.text()).toContain('You become an Admin once Sam accepts.');
  cloud.answers['GET hand-overs'] = [offer];
  await page.press('Hand over');
  expect(page.text()).toContain('Waiting for Sam');
  expect(asked).toEqual([
    {
      route: 'POST networks/:id/hand-over',
      params: { id: HOME },
      body: { to: PEOPLE.sam },
    },
  ]);
});

it('a hand-over that waits can be taken back, also after a reload', async () => {
  const cloud = createPeopleCloud({ 'GET hand-overs': [offer] });
  const { asked } = await page.show(<NetworkSettings />, { cloud });
  expect(page.text()).toContain('Waiting for Sam');
  expect(page.get('Hand over…')).toBeUndefined();
  expect(page.get('Accept')).toBeUndefined();
  cloud.answers['GET hand-overs'] = [];
  await page.press('Cancel hand-over');
  expect(asked.map(({ route }) => route)).toEqual(['DELETE networks/:id/hand-over']);
  expect(page.get('Hand over…')).toBeDefined();
});

it('others can read it, leave it, and accept it', async () => {
  const cloud = createPeopleCloud({
    'GET hand-overs': [offer],
    'GET networks/:id/people/:person/effect': { machines: 1, people: 3 },
  });
  const { asked } = await page.show(<NetworkSettings />, { directory: asSam, cloud });
  expect(page.get('Name')).toBeUndefined();
  expect(page.get('Delete network…')).toBeUndefined();
  expect(page.text()).toContain('Alex wants to hand Alex’s network to you');
  await page.press('Accept');
  await page.press('Leave network…');
  expect(page.text()).toContain(
    '1 machine you brought here leaves, and 3 people lose access to it. Access ends both ways.',
  );
  await page.press('Leave');
  expect(asked.map(({ route }) => route)).toEqual([
    'POST networks/:id/hand-over/answer',
    'POST networks/:id/leave',
  ]);
});

it('a second hand-over asks first, naming the one it replaces', async () => {
  const cloud = createPeopleCloud();
  const { asked } = await page.show(<NetworkSettings />, { cloud });
  await page.press('Hand over…');
  await page.type('People', 'pri');
  await page.press('Priya');
  // Offered from another window since this one read it.
  cloud.answers['GET hand-overs'] = [offer];
  await page.press('Hand over');
  expect(page.text()).toContain('This takes back the hand-over to Sam.');
  expect(asked).toEqual([]);
  await page.press('Hand over');
  expect(asked.map(({ body }) => body)).toEqual([{ to: PEOPLE.jo }]);
});

it('hands nothing over while it can’t tell whether another one waits', async () => {
  const cloud = createPeopleCloud();
  const { asked } = await page.show(<NetworkSettings />, { cloud });
  await page.press('Hand over…');
  await page.type('People', 'pri');
  await page.press('Priya');
  cloud.refusals.set('GET hand-overs', { ok: false, error: 'timeout' });
  await page.press('Hand over');
  expect(page.text()).toContain('Can’t reach Conduit Cloud.');
  expect(asked).toEqual([]);
});

it('says when a hand-over couldn’t be taken back', async () => {
  const cloud = createPeopleCloud({ 'GET hand-overs': [offer] });
  cloud.refusals.set('DELETE networks/:id/hand-over', { ok: false, error: 'timeout' });
  await page.show(<NetworkSettings />, { cloud });
  await page.press('Cancel hand-over');
  expect(page.text()).toContain('Can’t reach Conduit Cloud.');
  expect(page.text()).toContain('Waiting for Sam');
});

it('stays open and says why when the network wasn’t deleted', async () => {
  const cloud = createPeopleCloud();
  cloud.refusals.set('DELETE networks/:id', { ok: false, error: 'timeout' });
  await page.show(<NetworkSettings />, { cloud });
  await page.press('Delete network…');
  await page.type('Type “Alex’s network”', 'Alex’s network');
  await page.press('Delete');
  expect(page.text()).toContain('Can’t reach Conduit Cloud.');
  expect(page.get('Delete')).toBeDefined();
});

it('says when an answer to a hand-over was refused, and keeps the offer', async () => {
  const cloud = createPeopleCloud({ 'GET hand-overs': [offer] });
  cloud.refusals.set('POST networks/:id/hand-over/answer', { ok: false, error: 'timeout' });
  await page.show(<NetworkSettings />, { cloud, directory: asSam });
  await page.press('Accept');
  expect(page.alert()).toContain('Can’t reach Conduit Cloud.');
  expect(page.get('Accept')).toBeDefined();
});

it('asks before taking back a hand-over to someone it can’t name, and can cancel it', async () => {
  const cloud = createPeopleCloud();
  const { asked } = await page.show(<NetworkSettings />, { cloud });
  await page.press('Hand over…');
  await page.type('People', 'pri');
  await page.press('Priya');
  const unseen = { ...offer, to: '00000000-0000-4000-8000-000000000098' };
  cloud.answers['GET hand-overs'] = [unseen];
  await page.press('Hand over');
  expect(page.text()).toContain('This takes back a hand-over that waits for an answer.');
  expect(asked).toEqual([]);
  await page.press('Hand over');
  expect(asked.map(({ body }) => body)).toEqual([{ to: PEOPLE.jo }]);
  expect(page.text()).toContain('Waiting for an answer');
  await page.press('Cancel hand-over');
  expect(asked.at(-1)?.route).toBe('DELETE networks/:id/hand-over');
});

it('asks again about the hand-over it takes back when someone else is picked', async () => {
  const cloud = createPeopleCloud();
  const { asked } = await page.show(<NetworkSettings />, { cloud });
  await page.press('Hand over…');
  await page.type('People', 'pri');
  await page.press('Priya');
  cloud.answers['GET hand-overs'] = [offer];
  await page.press('Hand over');
  expect(page.text()).toContain('This takes back the hand-over to Sam.');
  await page.press('Remove Priya');
  expect(page.text()).not.toContain('This takes back');
  await page.type('People', 'pri');
  await page.press('Priya');
  await page.press('Hand over');
  expect(page.text()).toContain('This takes back the hand-over to Sam.');
  expect(asked).toEqual([]);
});

it('the keyboard stays with the offers once one was answered', async () => {
  const cloud = createPeopleCloud({ 'GET hand-overs': [offer] });
  await page.show(<NetworkSettings />, { cloud, directory: asSam });
  page.need('Decline').focus();
  cloud.answers['GET hand-overs'] = [];
  await page.press('Decline');
  expect(page.get('Decline')).toBeUndefined();
  expect(document.activeElement).not.toBe(document.body);
});
