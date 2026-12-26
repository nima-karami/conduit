// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { MACHINES } from '../dashboard/network.fake';
import { peopleHarness } from '../sharing/testing';
import { SignOutHere } from './sign-out-dialog';

const status = vi.hoisted(() => vi.fn());
vi.mock('../bridge', async (original) => ({
  ...(await original<typeof import('../bridge')>()),
  callsOn: () => ({ library: { status } }),
}));

const page = peopleHarness();
const LOST = 'Library changes that aren’t in the Cloud yet will be lost.';
const show = (thisMachine: string | null = MACHINES.laptop) =>
  page.show(<SignOutHere onClose={() => {}} />, { thisMachine });
beforeEach(() => void status.mockReset());

it('warns only when changes made here haven’t reached the Cloud', async () => {
  status.mockResolvedValue({ unsent: 2 });
  await show();
  expect(page.text()).toContain(LOST);
});

it('says nothing when everything has, or nobody can tell, and still signs out', async () => {
  status.mockResolvedValue({ unsent: 0 });
  await show();
  expect(page.text()).not.toContain(LOST);
  await page.show(null);
  status.mockRejectedValue(new Error('offline'));
  await show();
  expect(page.text()).not.toContain(LOST);
  expect(page.need('Sign out').disabled).toBe(false);
});

it('a browser keeps no copy, so it doesn’t ask', async () => {
  await show(null);
  expect(status).not.toHaveBeenCalled();
});
