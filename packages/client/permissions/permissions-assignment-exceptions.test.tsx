// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { Assignment } from '../../workspace/conduit-mcp/policy-types';
import { PermissionsAssignmentExceptions } from './permissions-assignment-exceptions';

it('edits only supported fields and scopes while preserving the rest of the assignment', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const initial: Assignment = {
    profileId: 'worker',
    onScreenOnly: true,
    applyNative: true,
    pinned: ['focus_session.reach'],
    exceptions: [{ tool: 'focus_session', scope: { kind: 'anywhere' }, rule: { decision: 'ask' } }],
  };
  const changed = vi.fn();
  function Wrapper() {
    const [draft, setDraft] = useState(initial);
    return (
      <PermissionsAssignmentExceptions
        assignment={draft}
        disabled={false}
        onChange={(next) => {
          changed(next);
          setDraft(next);
        }}
      />
    );
  }
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<Wrapper />));
  const click = (element: Element | null | undefined) =>
    act(async () => (element as HTMLElement).click());
  const named = (selector: string, text: string) =>
    [...document.querySelectorAll(selector)].find((item) => item.textContent?.trim() === text);
  const trigger = (label: string, scope: ParentNode = host) =>
    scope.querySelector<HTMLButtonElement>(`button.selectfield[aria-label="${label}"]`);
  const choose = async (label: string, option: string, scope: ParentNode = host) => {
    await click(trigger(label, scope));
    await click(named('[role="menuitem"]', option));
  };
  // The app's own selects: the browser's look on no platform.
  expect(host.querySelector('select')).toBeNull();
  expect(host.textContent).not.toContain('focus_session');
  await choose('Reach', 'Sessions it opened');
  await choose('When', 'Always');
  await choose('Move', 'Never switch your view');
  expect(changed.mock.lastCall?.[0]).toMatchObject({
    ...initial,
    exceptions: [
      {
        tool: 'focus_session',
        rule: { decision: 'ask', reach: 'opened', when: 'always', move: 'no' },
      },
    ],
  });
  await choose('Scope', 'Exact path');
  const path = [...host.querySelectorAll('label')]
    .find((item) => item.textContent?.includes('Absolute path'))
    ?.querySelector('input');
  if (!path) throw new Error('Missing path');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(path, '/work/a');
    path.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const button = (text: string) =>
    [...host.querySelectorAll('button')].find((item) => item.textContent === text);
  await act(async () => button('Apply target')?.click());
  expect(changed.mock.lastCall?.[0].exceptions[0].scope).toEqual({ kind: 'path', path: '/work/a' });
  const addFields = [...host.querySelectorAll('fieldset')].find(
    (item) => item.querySelector('legend')?.textContent === 'Add exception',
  ) as HTMLFieldSetElement;
  await choose('Action', 'List the agents it can open', addFields);
  await click(trigger('Decision', addFields));
  expect(named('[role="menuitem"]', 'Allow')).toBeDefined();
  expect(named('[role="menuitem"]', 'Ask')).toBeUndefined();
  await click(named('[role="menuitem"]', 'Allow'));
  await act(async () => button('Add exception')?.click());
  expect(changed.mock.lastCall?.[0].exceptions).toHaveLength(2);
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label^="Remove exception 1"]')?.click(),
  );
  expect(changed.mock.lastCall?.[0].exceptions).toHaveLength(1);
  await act(async () => root.unmount());
  host.remove();
});
