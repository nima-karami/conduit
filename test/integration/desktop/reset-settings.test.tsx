// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { disposeHarnesses, harness } from '../../../apps/engine/domain/testing/fakes';
import { SettingsProvider, useSettings } from '../../../packages/client/settings/settings';
import type { ServerSettings } from '../../../packages/workspace/contracts/server-protocol';
import type { WebviewToHost } from '../../../packages/workspace/protocol';
import { type AppSettings, DEFAULT_SETTINGS } from '../../../packages/workspace/settings';
import { mirrorServerKeys } from '../../../packages/workspace/workbench/settings-mirror';

const posted = vi.hoisted(() => [] as WebviewToHost[]);
vi.mock('../../../packages/client/bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../packages/client/bridge')>()),
  post: (message: WebviewToHost) => posted.push(message),
}));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
let root: Root | null = null;
beforeEach(() => {
  posted.length = 0;
});
afterEach(async () => {
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  await disposeHarnesses();
});

const off = { access: 'off' } as const;
const KEPT = {
  conduitMcp: false,
  mcpGateMigrated: true,
  networkBindHost: '127.0.0.1',
  networkPort: 50123,
  networkSelfName: 'Build bench',
};
const PREFERENCES = {
  autoRelaunchStale: true,
  autoResume: 'off',
  restoreSessions: false,
  scrollbackPersistence: false,
  trackCwd: false,
} as const;

async function mount(settings: AppSettings) {
  let shown: ReturnType<typeof useSettings> | undefined;
  function Probe() {
    shown = useSettings();
    return null;
  }
  const mounted = createRoot(document.createElement('div'));
  root = mounted;
  await act(async () =>
    mounted.render(
      <SettingsProvider>
        <Probe />
      </SettingsProvider>,
    ),
  );
  const now = () => {
    if (!shown) throw new Error('Settings are not mounted');
    return shown;
  };
  await act(async () => now().hydrate(settings));
  return now;
}

it('Reset all resets preferences and keeps what protects or names the machine', async () => {
  const h = harness({
    files: {
      'server-settings.json': JSON.stringify({
        version: 1,
        settings: {
          ...KEPT,
          ...PREFERENCES,
          mcpToolPolicy: { open_session: off, send_message: off },
          mcpToolPolicyByCli: { codex: { open_file: off } },
        },
      }),
    },
  });
  const before = h.domain.settings();
  expect(before).toMatchObject({ ...KEPT, ...PREFERENCES });
  expect(before.mcpToolPolicy.open_session.access).toBe('off');
  const now = await mount({ ...mirrorServerKeys(DEFAULT_SETTINGS, before), theme: 'nord' });

  await act(async () => now().resetAll());
  const patch = posted.find((message) => message.type === 'updateServerSettings');
  if (!patch) throw new Error('Nothing was sent to the server');
  const answer = (await h.call('serverSettings.patch', { patch: patch.patch })) as {
    settings: ServerSettings;
  };
  await act(async () => now().settleServerPatch(patch.requestId, true, answer.settings));

  const { mcpToolPolicy, mcpToolPolicyByCli } = before;
  const kept = { ...KEPT, mcpToolPolicy, mcpToolPolicyByCli };
  expect(h.domain.settings()).toMatchObject(kept);
  expect(now().settings).toMatchObject(kept);
  for (const key of Object.keys(PREFERENCES) as (keyof typeof PREFERENCES)[])
    expect(h.domain.settings()[key], key).toBe(DEFAULT_SETTINGS[key]);
  expect(now().settings.theme).toBe(DEFAULT_SETTINGS.theme);
});
