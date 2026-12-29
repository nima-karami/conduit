// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

const { create } = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('./host/desktop-host', () => ({
  createDesktopHost(...args: unknown[]) {
    create(...args);
    return { network: { machines: () => [], subscribe: () => () => {} } };
  },
}));
vi.mock('./host/cloud-spaces', async (original) => ({
  ...(await original<object>()),
  createCloudSpaces: () => ({ handle: (message: unknown) => message }),
}));

afterEach(() => {
  delete (window as { agentDeck?: unknown }).agentDeck;
});

it('sends what a terminal on another machine reports to the app, which has the log', async () => {
  const post = vi.fn();
  (window as { agentDeck?: unknown }).agentDeck = { post, subscribe: () => () => {}, network: {} };
  await import('./bridge');
  const { log } = create.mock.calls[0][1];
  const data = { sessionId: 's', connectionId: 'c' };
  for (const level of ['info', 'warn', 'debug']) {
    log[level]('network', 'A terminal on another machine failed', data);
    expect(post).toHaveBeenLastCalledWith({
      type: 'log',
      message: 'A terminal on another machine failed',
      level,
      scope: 'network',
      data,
    });
  }
});

it('numbers a read for this computer, so that an answer from before a save is dropped', async () => {
  vi.resetModules();
  const post = vi.fn();
  (window as { agentDeck?: unknown }).agentDeck = { post, subscribe: () => () => {}, network: {} };
  const { post: send } = await import('./bridge');
  send({ type: 'readFile', path: '/a.md' });
  expect(post).toHaveBeenLastCalledWith({
    type: 'readFile',
    path: '/a.md',
    asked: expect.any(Number),
  });
});
