// @vitest-environment jsdom
import { act } from 'react';
import { expect, it } from 'vitest';
import { MACHINES, PEOPLE } from '../dashboard/network.fake';
import { createPeopleCloud } from '../dashboard/people/people.fake';
import { AccessRequestInbox } from './access-request-inbox';
import { peopleHarness } from './testing';

const page = peopleHarness();
const on = { kind: 'session', machine: MACHINES.laptop, session: 'checkout' } as const;
const request = { id: PEOPLE.jo, from: PEOPLE.sam, on, at: 1, level: 'control' } as const;

it('requires a separate activation to grant View after opening the row', async () => {
  const cloud = createPeopleCloud({ 'POST access-requests/:id/answer': {} });
  const { asked } = await page.show(
    <AccessRequestInbox requests={[{ ...request, level: 'view' }]} />,
    { cloud },
  );
  const opener = page.need('Sam, Asks for View on Checkout refactor');
  const enter = (repeat = false) =>
    act(async () => {
      const target = document.activeElement;
      const activate = target?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', repeat, bubbles: true, cancelable: true }),
      );
      // jsdom dispatches the key event without the button's native default click.
      if (activate && target instanceof HTMLButtonElement) target.click();
    });
  opener.focus();
  await enter();
  await enter(true);
  await enter();
  expect(opener.getAttribute('aria-expanded')).toBe('true');
  expect(asked).toEqual([]);
  const group = document.querySelector('[role="group"][aria-label="Access request from Sam"]');
  expect(document.activeElement).toBe(group);
  const allow = page.need('Allow');
  await act(async () => {
    allow.dispatchEvent(new MouseEvent('click', { detail: 2, bubbles: true }));
  });
  expect(asked).toEqual([]);
  await page.press('Back');
  const pointer = { clientX: 40, clientY: 80, detail: 1, bubbles: true };
  await act(async () => {
    opener.dispatchEvent(new MouseEvent('click', pointer));
  });
  const reopenedAllow = page.need('Allow');
  reopenedAllow.focus();
  await act(async () => {
    // When layout moves the second click to a different target, its count can restart.
    reopenedAllow.dispatchEvent(new MouseEvent('click', pointer));
  });
  expect(asked).toEqual([]);
  // jsdom does not implement sequential focus navigation.
  expect(document.activeElement?.querySelector('button')).toBe(reopenedAllow);
  reopenedAllow.focus();
  await enter();
  expect(asked).toEqual([
    {
      route: 'POST access-requests/:id/answer',
      params: { id: request.id },
      body: { level: 'view' },
    },
  ]);
});

it('asks for confirmation before allowing Control', async () => {
  const cloud = createPeopleCloud({ 'POST access-requests/:id/answer': {} });
  const { asked } = await page.show(<AccessRequestInbox requests={[request]} />, { cloud });
  expect(document.querySelector('.needs-access-request')).toBeNull();
  await page.press('Sam, Asks to type in Checkout refactor');
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Access request from Sam');
  await page.press('Back');
  expect(document.activeElement?.getAttribute('aria-expanded')).toBe('false');
  await page.press('Sam, Asks to type in Checkout refactor');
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
  await page.press('Sam, Asks to type in Checkout refactor');
  await page.press('Decline');
  expect(asked).toContainEqual({
    route: 'POST access-requests/:id/answer',
    params: { id: request.id },
    body: { level: null },
  });
});
