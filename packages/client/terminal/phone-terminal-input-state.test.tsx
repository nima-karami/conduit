// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { NetworkStoreContext } from '../shell/seams';
import { createSignedOutNetwork } from '../shell/signed-out-network';
import { PhoneTerminalInput } from './phone-terminal-input';

const { ask } = vi.hoisted(() => ({ ask: vi.fn() }));
vi.mock('../host-request', () => ({ requestHost: ask }));

it.each([
  [{ status: 'interrupted' }, 'Sent without Enter'],
  [null, 'May not have been sent'],
])('keeps a draft without a retry after reply %j', async (reply, status) => {
  ask.mockReset().mockResolvedValue(reply);
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const before = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <NetworkStoreContext value={createSignedOutNetwork()}>
          <PhoneTerminalInput
            sessionId="agent"
            visible
            enabled
            needsControl={false}
            terminal={() => ({
              modes: { bracketedPasteMode: true, applicationCursorKeysMode: false },
              options: {},
              input: vi.fn(),
            })}
          />
        </NetworkStoreContext>,
      ),
    );
    const input = container.querySelector('textarea');
    const write = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (!input || !write) throw new Error('Missing terminal composer input');
    await act(async () => {
      write.call(input, 'one\ntwo');
      input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    });
    await act(async () => {
      const form = container.querySelector('form');
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(input.value).toBe('one\ntwo');
    expect(container.querySelector('[role="status"]')?.textContent).toBe(status);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][0](1)).toMatchObject({ data: '\x1b[200~one\rtwo\x1b[201~' });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    env.IS_REACT_ACT_ENVIRONMENT = before;
  }
});

it('keeps notices above the composer for as long as it is there', async () => {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  env.IS_REACT_ACT_ENVIRONMENT = true;
  const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect');
  rect.mockReturnValue({ top: window.innerHeight - 130, height: 130 } as DOMRect);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const foot = () => document.documentElement.style.getPropertyValue('--toast-foot');
  const composer = (visible: boolean) =>
    act(async () =>
      root.render(
        <NetworkStoreContext value={createSignedOutNetwork()}>
          <PhoneTerminalInput
            sessionId="agent"
            visible={visible}
            enabled
            needsControl={false}
            terminal={() => null}
          />
        </NetworkStoreContext>,
      ),
    );
  try {
    await composer(true);
    expect(foot()).toBe('130px');
    await composer(false);
    expect(foot()).toBe('');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    rect.mockRestore();
    env.IS_REACT_ACT_ENVIRONMENT = false;
  }
});
