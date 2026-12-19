const OFFLINE_SCENES = new Set(['links-all', 'links-panel-slow', 'links-person-offline-banner']);

const LINUX_STANDARD_SCENES = new Set([
  'sidebar-session-tree',
  'image-diff',
  'settings-library',
  'settings-library-preview',
  'settings-library-warning',
  'settings-mcp-roles-library',
]);

export const MAC_APP_SCENES = [
  'mac-topbar-windowed',
  'mac-topbar-full-screen',
  'mac-settings-general-menu-bar',
  'mac-shortcuts',
  'update-about-unsupported',
  'update-about-refused',
  'update-about-error',
  'update-card-ready',
  'update-card-refused',
  'update-card-install-failed',
];

/**
 * The Mac app scenes to run. A Mac's default is all of them; elsewhere they run only when named,
 * and a named mac-* scene is refused, so no other platform's picture can pass for a Mac's.
 */
export function selectMacAppScenes(wanted, platform) {
  const scenes =
    platform === 'darwin' && !wanted.length
      ? MAC_APP_SCENES
      : wanted.filter((name) => MAC_APP_SCENES.includes(name));
  const refused = platform === 'darwin' ? [] : scenes.filter((name) => name.startsWith('mac-'));
  return { scenes, refused };
}

export function selectScenes(wanted, platform, standardScenes) {
  const links = wanted.filter((name) => name.startsWith('links-'));
  const scenes = wanted.length
    ? wanted.filter((name) => !name.startsWith('links-'))
    : standardScenes;
  const explicitLinuxScenes =
    platform === 'linux' &&
    wanted.length > 0 &&
    scenes.length > 0 &&
    scenes.every((name) => LINUX_STANDARD_SCENES.has(name));
  if (platform !== 'win32' && !explicitLinuxScenes && (scenes.length || !links.length)) {
    throw new Error(
      'Select Links scenes explicitly for headless captures, e.g. npm run shots -- links-panel-person-connected',
    );
  }
  if (platform !== 'linux' && links.some((name) => OFFLINE_SCENES.has(name))) {
    throw new Error('Guest slow and offline Links scenes require Linux');
  }
  for (const scene of scenes) {
    if (!standardScenes.includes(scene)) throw new Error(`Unknown scene: ${scene}`);
  }
  if (!scenes.length && !links.length) throw new Error('No scenes selected');
  return { scenes, links, withOffline: links.some((name) => OFFLINE_SCENES.has(name)) };
}
