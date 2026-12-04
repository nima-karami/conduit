// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { HC_PINNED_VERSION } from '../../src/contracts/hc';
import type { ServerUiState } from '../../src/protocol';
import { ServerBanner } from '../../webview/components/server-banner';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let root: Root | null = null;
afterEach(async () => {
  const r = root;
  root = null;
  if (r) await act(async () => r.unmount());
});

function button(host: HTMLElement, label: string): HTMLButtonElement {
  const b = [...host.querySelectorAll('button')].find((el) => el.textContent?.includes(label));
  expect(b, `${label} button`).toBeDefined();
  if (!b) throw new Error(`no ${label} button`);
  return b;
}

async function render(state: ServerUiState) {
  const host = document.createElement('div');
  const r = createRoot(host);
  root = r;
  const onRetry = vi.fn();
  const onStopAllAndContinue = vi.fn();
  const onRestartAgentsToUpdate = vi.fn();
  await act(async () =>
    r.render(
      <ServerBanner
        state={state}
        onRetry={onRetry}
        onStopAllAndContinue={onStopAllAndContinue}
        onRestartAgentsToUpdate={onRestartAgentsToUpdate}
      />,
    ),
  );
  return { host, onRetry, onStopAllAndContinue, onRestartAgentsToUpdate };
}

describe('ServerBanner', () => {
  it('stays hidden while connecting or reconnecting', async () => {
    for (const state of [{ state: 'connecting' }, { state: 'reconnecting' }] as const) {
      const { host } = await render(state);
      expect(host.querySelector('[role="status"]')).toBeNull();
      await act(async () => root?.unmount());
      root = null;
    }
  });

  it('shows the unavailable log path and retries', async () => {
    const { host, onRetry } = await render({
      state: 'unavailable',
      reason: 'start-failed',
      logPath: '/tmp/server.log',
    });
    expect(host.textContent).toContain('/tmp/server.log');
    const retry = button(host, 'Retry');
    await act(async () => retry.click());
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('offers Stop all agents and continue when a newer Conduit runs the agents', async () => {
    const { host, onStopAllAndContinue } = await render({
      state: 'downgrade',
      serverVersion: '9.9.9',
    });
    expect(host.textContent).toContain('A newer Conduit is running its agents');
    const stop = button(host, 'Stop all agents and continue');
    await act(async () => stop.click());
    expect(onStopAllAndContinue).toHaveBeenCalledOnce();
  });

  it('shows stopped reason and retry', async () => {
    const { host, onRetry } = await render({
      state: 'stopped',
      reason: 'budget exhausted',
      logPath: '/tmp/log',
    });
    expect(host.textContent).toContain('budget exhausted');
    expect(host.textContent).toContain('/tmp/log');
    await act(async () => button(host, 'Retry').click());
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('words the restart-budget stop without repeating the service', async () => {
    const { host } = await render({
      state: 'stopped',
      reason: 'after ending 4 times within an hour',
      logPath: '/tmp/log',
    });
    expect(host.textContent).toContain(
      "Conduit's background service stopped after ending 4 times within an hour.",
    );
  });

  it('shows runtime starting and degraded notices', async () => {
    const starting = await render({ state: 'connected', runtime: { state: 'starting' } });
    expect(starting.host.textContent).toContain('starting');
    await act(async () => root?.unmount());
    root = null;
    const degraded = await render({
      state: 'connected',
      runtime: { state: 'degraded', reason: 'token store unreadable', hcVersion: '1' },
    });
    expect(degraded.host.textContent).toContain('token store unreadable');
    expect(degraded.host.querySelector('button')).toBeNull();
  });

  it('shows the runtime unavailable reason and log, with no action', async () => {
    const { host } = await render({
      state: 'connected',
      runtime: {
        state: 'unavailable',
        reason: 'token store unavailable',
        logPath: '/tmp/runtime.log',
      },
    });
    expect(host.textContent).toContain('token store unavailable');
    expect(host.textContent).toContain('/tmp/runtime.log');
    expect(host.querySelector('button')).toBeNull();
  });

  it('renders nothing when connected and the runtime is ready', async () => {
    const { host } = await render({
      state: 'connected',
      runtime: { state: 'ready', hcVersion: HC_PINNED_VERSION },
    });
    expect(host.firstChild).toBeNull();
  });

  it('explains when the terminal supervisor does not answer', async () => {
    const { host } = await render({
      state: 'unavailable',
      reason: 'hc-unresponsive',
      logPath: '/tmp/server.log',
    });
    expect(host.textContent).toContain('terminal supervisor did not respond');
  });

  it('says the credentials were refused for auth-refused', async () => {
    const { host } = await render({
      state: 'unavailable',
      reason: 'auth-refused',
      logPath: '/tmp/server.log',
    });
    expect(host.textContent).toContain("refused this app's credentials");
  });

  it('shows the running engine version and offers the confirmed restart for a compatible update', async () => {
    const { host, onRestartAgentsToUpdate } = await render({
      state: 'connected',
      runtime: { state: 'degraded', reason: 'core replaced', hcVersion: '0.1.16' },
    });
    expect(host.textContent).toContain(
      'The terminal engine has an update (running 0.1.16). Restart agents to use the new version.',
    );
    await act(async () => button(host, 'Restart agents to update').click());
    expect(onRestartAgentsToUpdate).toHaveBeenCalledOnce();
  });

  it('offers the confirmed restart for a pending terminal engine update', async () => {
    const state: ServerUiState = {
      state: 'connected',
      runtime: {
        state: 'unavailable',
        reason: 'terminal engine update pending',
        logPath: '/tmp/runtime.log',
      },
    };
    const { host, onRestartAgentsToUpdate } = await render(state);
    const restart = button(host, 'Restart agents to update');
    await act(async () => restart.click());
    expect(onRestartAgentsToUpdate).toHaveBeenCalledOnce();
  });
});
