// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { CompactEditorHeader } from './compact-editor';
import type { PhoneTab } from './seams';

it('puts one tab in the tab order and selects and focuses tabs with the arrow keys', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const oldEnv = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  function Demo() {
    const [tab, pick] = useState<PhoneTab>('terminal');
    return (
      <CompactEditorHeader
        tab={tab}
        name="Agent"
        machine="Laptop"
        changes={3}
        back={() => {}}
        pick={pick}
      />
    );
  }
  try {
    await act(async () => root.render(<Demo />));
    const tabs = container.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    expect([...tabs].map((tab) => tab.tabIndex)).toEqual([0, -1, -1, -1]);
    tabs[0].focus();
    await act(async () => {
      tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(document.activeElement).toBe(tabs[3]);
    expect(tabs[3].getAttribute('aria-selected')).toBe('true');
    expect([...tabs].map((tab) => tab.tabIndex)).toEqual([-1, -1, -1, 0]);
    expect(tabs[2].getAttribute('aria-label')).toBe('Changes (3)');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    env.IS_REACT_ACT_ENVIRONMENT = oldEnv;
  }
});
