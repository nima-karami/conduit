// @vitest-environment jsdom
import { BUILT_IN_PROFILES, WORKER_PROFILE } from '@conduit/workspace/conduit-mcp/policy-profiles';
import { TOOL_NAMES } from '@conduit/workspace/conduit-mcp/tool-policy';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { nextOverlayId, registerOverlay, unregisterOverlay } from '../overlays/overlay-store';
import { RolePage } from './role-page';

it('opens the role at its heading and stages changes to its tool rules', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const profile = {
    ...WORKER_PROFILE,
    id: 'p-reviewer',
    name: 'Reviewer',
    builtIn: false,
  } as const;
  const onChange = vi.fn(() => true);
  const render = (saved = profile) =>
    act(async () =>
      root.render(
        <RolePage
          profile={saved}
          usage={1}
          unsaved={false}
          readOnly={false}
          libraryHere={false}
          onBack={vi.fn()}
          onShowAgents={vi.fn()}
          onDuplicate={vi.fn()}
          onDelete={vi.fn()}
          onChange={onChange}
        />,
      ),
    );
  try {
    await render();
    expect(document.activeElement?.textContent).toBe('Reviewer');
    expect([...host.querySelectorAll('code')].map((tool) => tool.textContent).sort()).toEqual(
      [...TOOL_NAMES].sort(),
    );
    const dismiss = vi.fn();
    const overlay = nextOverlayId();
    registerOverlay(overlay, 'panel', dismiss);
    try {
      const name = host.querySelector('input');
      if (!name) throw new Error('Missing role name');
      name.focus();
      const enterName = (value: string) =>
        act(async () => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
            name,
            value,
          );
          name.dispatchEvent(new Event('input', { bubbles: true }));
        });
      await enterName('Draft');
      expect(name.value).toBe('Draft');
      await act(async () =>
        name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
      );
      expect(dismiss).not.toHaveBeenCalled();
      expect(name.value).toBe('Reviewer');
      expect(document.activeElement).toBe(name);
      expect(onChange).not.toHaveBeenCalled();
      await enterName('Saved draft');
      await act(async () => name.blur());
      expect(onChange).toHaveBeenCalledExactlyOnceWith({ ...profile, name: 'Saved draft' });
      onChange.mockClear();
    } finally {
      unregisterOverlay(overlay);
    }
    const rule = host.querySelector('[aria-label="list_sessions decision"]');
    const deny = [...(rule?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent === 'Deny',
    );
    expect(deny).toBeDefined();
    await act(async () => deny?.click());
    expect(onChange).toHaveBeenCalledWith({
      ...profile,
      rules: {
        ...profile.rules,
        list_sessions: { ...profile.rules.list_sessions, decision: 'deny' },
      },
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('makes built-in role rules read-only and offers duplication', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const duplicate = vi.fn();
  try {
    await act(async () =>
      root.render(
        <RolePage
          profile={BUILT_IN_PROFILES[0]}
          usage={0}
          unsaved={false}
          readOnly={false}
          libraryHere={false}
          onBack={vi.fn()}
          onShowAgents={vi.fn()}
          onDuplicate={duplicate}
          onDelete={vi.fn()}
          onChange={vi.fn(() => true)}
        />,
      ),
    );
    expect(host.querySelector('[aria-label="list_sessions decision"]')).toBeNull();
    const buttons = [...host.querySelectorAll('button')];
    expect(buttons.some((button) => button.textContent === 'Delete')).toBe(false);
    await act(async () =>
      buttons.find((button) => button.textContent === 'Duplicate role')?.click(),
    );
    expect(duplicate).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
