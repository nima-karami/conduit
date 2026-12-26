// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { MACHINES, PEOPLE } from '../dashboard/network.fake';
import { createPeopleCloud } from '../dashboard/people/people.fake';
import { AccessRequestInbox } from './access-request-inbox';
import { peopleHarness } from './testing';

const page = peopleHarness();
const on = { kind: 'session', machine: MACHINES.laptop, session: 'checkout' } as const;
const request = { id: PEOPLE.jo, from: PEOPLE.sam, on, at: 1, level: 'control' } as const;

it('asks for confirmation before allowing Control', async () => {
  const cloud = createPeopleCloud({ 'POST access-requests/:id/answer': {} });
  const { asked } = await page.show(<AccessRequestInbox requests={[request]} />, { cloud });
  await page.press('Allow');
  expect(asked).toEqual([]);
  expect(page.text()).toContain('Give Sam control?');
  await page.press('Give control');
  expect(asked).toContainEqual({
    route: 'POST access-requests/:id/answer',
    params: { id: request.id },
    body: { level: 'control' },
  });
});

it('declines without granting any level', async () => {
  const cloud = createPeopleCloud({ 'POST access-requests/:id/answer': {} });
  const { asked } = await page.show(<AccessRequestInbox requests={[request]} />, { cloud });
  await page.press('Decline');
  expect(asked).toContainEqual({
    route: 'POST access-requests/:id/answer',
    params: { id: request.id },
    body: { level: null },
  });
});
