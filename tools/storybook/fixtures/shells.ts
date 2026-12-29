import type {
  DesktopNetwork,
  DesktopStatus,
} from '../../../packages/workspace/contracts/desktop-network';

/** Desktop with an account. Nothing behind it answers but its own status. */
function desktopAccount(state: DesktopStatus['state']): DesktopNetwork {
  const status: DesktopStatus = {
    state,
    origin: 'https://cloud.example',
    connection: 'offline',
    machine: null,
    registered: false,
    failure: null,
  };
  return {
    invoke: async (request) =>
      request.op === 'status'
        ? { ok: true, value: status }
        : { ok: false, error: 'cloud_unreachable' },
    subscribe: () => () => {},
  };
}

/**
 * The shell a story runs in, where it isn't plain Desktop. bridge.ts reads it once, as the preview
 * loads, so it goes by the story's id; every change of story is a page load of its own.
 */
export function chooseShell(storyId: string) {
  if (storyId.startsWith('components-editor-browser-previews--')) delete window.agentDeck;
  if (storyId === 'components-shell-settings-page--general-notifications-blocked')
    delete window.agentDeck;
  if (storyId.startsWith('screens-desktop-account--'))
    Object.assign(window.agentDeck ?? {}, {
      network: desktopAccount(storyId.endsWith('--sign-out') ? 'signed-in' : 'signed-out'),
    });
}
