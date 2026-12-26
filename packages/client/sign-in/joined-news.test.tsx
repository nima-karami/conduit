// @vitest-environment jsdom
import type { DesktopStatus } from '@conduit/workspace/contracts/desktop-network';
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { MACHINES } from '../dashboard/network.fake';
import { peopleDirectory } from '../dashboard/people/people.fake';
import { peopleHarness } from '../sharing/testing';
import { useJoinedNews } from './joined-news';

const page = peopleHarness();
const say = vi.fn();
let tell: () => void;
const account = {
  status: (): DesktopStatus => current,
  subscribe: (cb: () => void) => {
    tell = cb;
    return () => {};
  },
};
let current: DesktopStatus;
const become = (state: DesktopStatus['state'], machine: string | null = null) =>
  act(async () => {
    current = { ...current, state, machine };
    tell();
  });
function News() {
  useJoinedNews(account, say);
  return null;
}
beforeEach(() => {
  current = {
    state: 'signed-out',
    origin: 'https://cloud.example',
    connection: 'offline',
    machine: null,
    registered: false,
    failure: null,
  };
});

it('says once that this computer is in the network, when the directory has it', async () => {
  const { network } = await page.show(<News />, { directory: null, status: 'signed-out' });
  await become('waiting');
  await become('signed-in', MACHINES.laptop);
  expect(say).not.toHaveBeenCalled();
  await act(async () => network.set(peopleDirectory, 'online'));
  expect(say.mock.calls).toEqual([['Laptop is in your network']]);
  await act(async () => network.set({ ...peopleDirectory, revision: 2 }));
  expect(say).toHaveBeenCalledTimes(1);
});

it('says nothing when Desktop starts signed in', async () => {
  current = { ...current, state: 'signed-in', machine: MACHINES.laptop };
  await page.show(<News />);
  expect(say).not.toHaveBeenCalled();
});

it('a sign-in that was given up is no news later', async () => {
  await page.show(<News />);
  await become('waiting');
  await become('signed-out');
  expect(say).not.toHaveBeenCalled();
});
