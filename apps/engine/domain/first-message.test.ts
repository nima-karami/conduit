import { afterEach, expect, it } from 'vitest';
import { disposeHarnesses, harness } from './testing/fakes';

afterEach(disposeHarnesses);
const params = (h: ReturnType<typeof harness>, extra = {}) => ({
  agentId: 'claude',
  home: h.home,
  firstMessage: 'Fix the login page',
  ...extra,
});

it('stores the first message once, for the agent it started', async () => {
  const h = harness();
  const made = await h.call('sessions.create', params(h));
  const sessionId = h.domain.sessions.list()[0].id;
  expect(made).toEqual({ sessionId, droppedRoots: [] });
  expect(h.firstMessages).toEqual([{ sessionId, body: 'Fix the login page' }]);
  await h.domain.agents.start(sessionId);
  expect(h.firstMessages).toHaveLength(1);
});

it('sends nothing when there is no first message', async () => {
  const h = harness();
  await h.call('sessions.create', params(h, { firstMessage: undefined }));
  expect(h.firstMessages).toEqual([]);
});

it.each(['message-invalid', 'messaging-off'] as const)(
  'opens nothing when the message is refused: %s',
  async (refusal) => {
    const h = harness({ firstMessageRefusal: refusal });
    await expect(h.call('sessions.create', params(h))).rejects.toThrow(refusal);
    expect(h.domain.sessions.list()).toEqual([]);
    expect(h.firstMessages).toEqual([]);
  },
);

it('keeps the agent and says why when its message could not be stored', async () => {
  const h = harness({ firstMessageError: 'disk full' });
  const made = await h.call('sessions.create', params(h));
  expect(made).toMatchObject({ messageError: 'disk full' });
  expect(h.domain.sessions.list()).toHaveLength(1);
});

it('starts the launcher a bare CLI name reaches, and no other program', async () => {
  const h = harness({
    clis: [
      {
        id: 'cli:claude',
        label: 'Claude',
        command: 'claude',
        args: [],
        icon: 'sparkle',
        color: '',
        cwdStrategy: 'workspaceFolder',
      },
    ],
  });
  await h.call('sessions.create', params(h, { agentId: 'claude' }));
  expect(h.domain.sessions.list()[0].agentId).toBe('cli:claude');
  await expect(h.call('sessions.create', params(h, { agentId: 'rm' }))).rejects.toThrow(
    'unknown-agent',
  );
});

it("never passes on a message as this computer's own when somebody else starts the agent", async () => {
  const h = harness();
  await expect(h.domain.agents.create(params(h))).rejects.toThrow('messaging-off');
  expect(h.domain.sessions.list()).toEqual([]);
  expect(h.firstMessages).toEqual([]);
  await h.domain.agents.create(params(h, { firstMessage: undefined }));
  expect(h.domain.sessions.list()).toHaveLength(1);
});
