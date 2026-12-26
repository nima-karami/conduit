// @vitest-environment jsdom
import type { LinksReplaced } from '@conduit/workspace/contracts/links-replaced';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LinksReplacedDialog } from './links-replaced';

const notice: LinksReplaced = {
  machines: [
    { id: 'w', name: 'Workstation', system: 'linux' },
    { id: 'o', name: 'Old box', system: null },
  ],
  people: [{ id: 's', name: 'Sam' }],
  undelivered: [],
  rules: [],
  unreadable: [],
};
const write = vi.fn();
const props = {
  command: (system: string | null) => (system ? `install for ${system}` : null),
  invite: vi.fn(),
  signIn: vi.fn(),
  dismiss: vi.fn(),
  onClose: vi.fn(),
};
let root: Root;
const show = (over: Partial<Parameters<typeof LinksReplacedDialog>[0]> = {}) =>
  act(async () => root.render(<LinksReplacedDialog notice={notice} {...props} {...over} />));
const named = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent) === name,
  );
const press = (name: string) => act(async () => named(name)?.click());

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: write } });
  write.mockResolvedValue(undefined);
  props.dismiss.mockResolvedValue({ ok: true, value: null });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('signed out, names what was linked and offers to sign in', async () => {
  await show();
  const text = document.querySelector('[role=dialog]')?.textContent;
  expect(text).toBe('Links are now your networkWorkstationOld boxSSamLaterSign in');
  expect(named('Dismiss Workstation')).toBeUndefined();
  expect(named('Invite Sam')).toBeUndefined();
  await press('Sign in');
  expect(props.signIn).toHaveBeenCalledTimes(1);
  await press('Later');
  expect(props.onClose).toHaveBeenCalledTimes(1);
  expect(props.dismiss).not.toHaveBeenCalled();
});

it('copies the command for a machine’s system, and offers none for an unknown one', async () => {
  await show();
  await press('Copy the command for Workstation');
  expect(write).toHaveBeenCalledWith('install for linux');
  expect(named('Copied')).toBeDefined();
  expect(named('Copy the command for Old box')).toBeUndefined();
});

it('signed in, each row can be dismissed, and the rest with one press', async () => {
  await show({ signIn: undefined });
  expect(named('Sign in')).toBeUndefined();
  await press('Dismiss Workstation');
  expect(props.dismiss).toHaveBeenCalledWith('w');
  await press('Dismiss');
  expect(props.dismiss).toHaveBeenLastCalledWith(null);
});

it('stays and says so when a dismissal didn’t work', async () => {
  props.dismiss.mockResolvedValue({ ok: false, error: 'timeout' });
  await show({ signIn: undefined });
  await press('Dismiss');
  expect(document.querySelector('[role=alert]')?.textContent).toBe('Can’t reach Conduit Cloud.');
});

it('gives back undelivered messages, and says what else was lost', async () => {
  await show({
    notice: {
      ...notice,
      undelivered: [{ to: 'Sam', text: 'Is the build green?' }],
      rules: ['Workstation may read shop'],
      unreadable: ['outbox.json.unreadable'],
    },
  });
  const text = document.querySelector('[role=dialog]')?.textContent;
  expect(text).toContain('Not deliveredSamIs the build green?');
  expect(text).toContain('Agent rules removedWorkstation may read shop');
  expect(text).toContain('Couldn’t be readoutbox.json.unreadable');
  await press('Copy the message to Sam');
  expect(write).toHaveBeenCalledWith('Is the build green?');
});

it('Dismiss can’t be pressed again while the first is on its way', async () => {
  let answer = (_: unknown) => {};
  props.dismiss.mockReturnValue(new Promise((done) => (answer = done)));
  await show({ signIn: undefined });
  await press('Dismiss');
  await press('Dismiss');
  await press('Dismiss Workstation');
  expect(props.dismiss).toHaveBeenCalledTimes(1);
  await act(async () => answer({ ok: true, value: {} }));
});

it('shows the subject and attachment names as text even with an empty body', async () => {
  await show({
    notice: {
      ...notice,
      undelivered: [
        {
          to: 'Sam',
          text: '',
          subject: '<em>Design</em>',
          attachmentNames: ['diagram.svg', 'brief.md'],
        },
      ],
    },
  });
  const dialog = document.querySelector('[role=dialog]');
  expect(dialog?.textContent).toContain('<em>Design</em>');
  expect(dialog?.textContent).toContain('diagram.svg');
  expect(dialog?.textContent).toContain('brief.md');
  expect(dialog?.querySelector('em')).toBeNull();
});

it('uses old link names for undelivered recipients and drops unknown machine codes', async () => {
  await show({
    notice: {
      ...notice,
      people: [{ id: 'guest:m-aabbccdd', name: 'Former user link' }],
      undelivered: [
        { to: 'remote-agent@m-aabbccdd, other-agent@m-deadbeef', text: 'Please review' },
      ],
    },
  });
  const dialog = document.querySelector('[role=dialog]');
  const names = 'remote-agent · Former user link, other-agent';
  expect(dialog?.textContent).toContain(names);
  expect(dialog?.innerHTML).not.toMatch(/m-aabbccdd|m-deadbeef/);
  await press(`Copy the message to ${names}`);
  expect(write).toHaveBeenCalledWith('Please review');
});
