const OFFLINE_SCENES = new Set(['links-all', 'links-panel-slow', 'links-person-offline-banner']);

const LINUX_STANDARD_SCENES = new Set([
  'sidebar-session-tree',
  'image-diff',
  'md-edit-page',
  'md-edit-page-mid',
  'md-edit-page-end',
  'settings-library',
  'settings-library-preview',
  'settings-library-warning',
  'settings-mcp-roles-library',
]);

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
