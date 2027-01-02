/**
 * One scene per Settings picture of the approved look (design/reference/liquid-night), named alike.
 * see docs/plans/2026-12-29-settings.plan.md
 */

import { captureConduitNetwork } from './conduit-network-capture.mjs';

const WIDE = { width: 1440, height: 900 };
const NARROW = { width: 900, height: 900 };
const PHONE = { width: 390, height: 876 };

const permissionStory = (tab, state, size) => ({
  story: `screens-settings-permissions-${tab}--${state}`,
  ...(size && { size }),
});
const story = (page, name) => ({ story: `screens-settings-${page}--${name}` });
const transitionFrames = Object.fromEntries(
  [
    ['', undefined],
    ['narrow-', NARROW],
    ['phone-', PHONE],
  ].flatMap(([prefix, size]) =>
    [
      ['leaving-1-start', 0.42],
      ['leaving-2-middle', 0.65],
      ['leaving-3-end', 0.9],
      ['returning', 0.28],
    ].map(([name, progress]) => [
      `settings-background-${prefix}${name}`,
      {
        story: 'screens-settings-background--button',
        size,
        transition: { progress, returning: name === 'returning' },
      },
    ]),
  ),
);

export const SETTINGS_SCENES = {
  ...transitionFrames,
  'settings-account': story('account', 'populated'),
  'settings-network': story('network', 'owner'),
  'settings-network-member': story('network', 'member'),
  'settings-network-offered': story('network', 'offered'),

  'settings-general': story('general', 'mac'),
  'settings-general-windows': story('general', 'windows'),
  'settings-general-web': story('about', 'web'),
  'settings-general-linux': story('general', 'populated'),
  'settings-appearance': story('appearance', 'populated'),
  'settings-appearance-changed': story('appearance', 'selected'),
  'settings-appearance-reduced': story('appearance', 'reduced'),
  'settings-shortcuts': story('shortcuts', 'populated'),
  'settings-shortcuts-recording': story('shortcuts', 'recording'),
  'settings-shortcuts-clash': story('shortcuts', 'clash'),
  'settings-about': story('about', 'mac'),
  'settings-about-ready': story('about', 'ready'),
  'settings-about-web': story('about', 'web'),
  'settings-release-notes': story('about', 'release-notes'),
  'settings-background-button': story('background', 'button'),
  'settings-background-alone': story('background', 'alone'),
  'settings-background-changed': story('background', 'changed'),
  'settings-background-resting': story('background', 'resting'),
  'settings-background-back': story('background', 'back'),
  'settings-background-mist-on-the-ridges': story('background', 'mist-on-the-ridges'),
  'settings-background-night-dunes': story('background', 'night-dunes'),
  'settings-background-star-trails': story('background', 'star-trails'),
  'settings-background-paper-lantern': story('background', 'paper-lantern'),
  'settings-background-narrow-button': { ...story('background', 'button'), size: NARROW },
  'settings-background-narrow-alone': { ...story('background', 'alone'), size: NARROW },
  'settings-background-narrow-changed': { ...story('background', 'changed'), size: NARROW },
  'settings-background-narrow-resting': { ...story('background', 'resting'), size: NARROW },
  'settings-background-narrow-back': { ...story('background', 'back'), size: NARROW },
  'settings-background-narrow-mist-on-the-ridges': {
    ...story('background', 'mist-on-the-ridges'),
    size: NARROW,
  },
  'settings-background-narrow-night-dunes': { ...story('background', 'night-dunes'), size: NARROW },
  'settings-background-narrow-star-trails': { ...story('background', 'star-trails'), size: NARROW },
  'settings-background-narrow-paper-lantern': {
    ...story('background', 'paper-lantern'),
    size: NARROW,
  },
  'settings-background-phone-button': { ...story('background', 'button'), size: PHONE },
  'settings-background-phone-alone': { ...story('background', 'alone'), size: PHONE },
  'settings-background-phone-changed': { ...story('background', 'changed'), size: PHONE },
  'settings-background-phone-resting': { ...story('background', 'resting'), size: PHONE },
  'settings-background-phone-back': { ...story('background', 'back'), size: PHONE },
  'settings-background-phone-mist-on-the-ridges': {
    ...story('background', 'mist-on-the-ridges'),
    size: PHONE,
  },
  'settings-background-phone-night-dunes': { ...story('background', 'night-dunes'), size: PHONE },
  'settings-background-phone-star-trails': { ...story('background', 'star-trails'), size: PHONE },
  'settings-background-phone-paper-lantern': {
    ...story('background', 'paper-lantern'),
    size: PHONE,
  },
  'settings-background-still-button': story('background', 'still-button'),
  'settings-background-still-alone': story('background', 'still-alone'),
  'settings-background-still-changed': story('background', 'still-changed'),
  'settings-background-still-resting': story('background', 'still-resting'),
  'settings-background-still-back': story('background', 'still-back'),
  'settings-background-still-mist-on-the-ridges': story('background', 'still-mist-on-the-ridges'),
  'settings-background-still-night-dunes': story('background', 'still-night-dunes'),
  'settings-background-still-star-trails': story('background', 'still-star-trails'),
  'settings-background-still-paper-lantern': story('background', 'still-paper-lantern'),
  'settings-machine': { story: 'screens-settings-machine--populated' },
  'settings-field-editing': story('network', 'editing-name'),
  'settings-field-failed': story('network', 'rename-failed'),
  'settings-field-hex': story('appearance', 'hex'),
  'settings-field-pattern': story('library', 'pattern'),
  'settings-field-refused': story('appearance', 'refused'),
  'settings-phone-field-editing': { ...story('network', 'editing-name'), size: PHONE },
  'settings-phone-field-failed': { ...story('network', 'rename-failed'), size: PHONE },
  'settings-phone-field-hex': { ...story('appearance', 'hex'), size: PHONE },
  'settings-phone-field-refused': { ...story('appearance', 'refused'), size: PHONE },
  'settings-field-machine': { story: 'screens-settings-machine--editing-name' },
  'settings-machine-remote-access': { story: 'screens-settings-machine--remote-access' },
  'settings-machine-offline': { story: 'screens-settings-machine--offline' },
  'settings-machine-older': { story: 'screens-settings-machine--older' },
  'settings-machine-pick': { story: 'screens-settings-machine--picker' },
  'settings-narrow-machine': { story: 'screens-settings-machine--populated', size: NARROW },
  'settings-agents': { story: 'screens-settings-agents--populated' },
  'settings-agents-review': { story: 'screens-settings-agents--review' },
  'settings-agents-file': { story: 'screens-settings-agents--file' },
  'settings-agents-codex': { story: 'screens-settings-agents--codex' },
  'settings-agents-claude': { story: 'screens-settings-agents--claude' },
  'settings-agents-opencode': { story: 'screens-settings-agents--open-code' },
  'settings-narrow-agents': { story: 'screens-settings-agents--populated', size: NARROW },
  'settings-narrow-agents-codex': { story: 'screens-settings-agents--codex', size: NARROW },
  'settings-phone-agents-codex': { story: 'screens-settings-agents--codex', size: PHONE },
  'settings-permissions-roles': permissionStory('roles', 'populated'),
  'settings-permissions-role': permissionStory('roles', 'role'),
  'settings-permissions-role-builtin': permissionStory('roles', 'built-in'),
  'settings-permissions-new-role': permissionStory('roles', 'new-role'),
  'settings-permissions-draft': permissionStory('roles', 'draft'),
  'settings-permissions-staged': permissionStory('roles', 'staged'),
  'settings-permissions-review': permissionStory('roles', 'review'),
  'settings-permissions-review-new': permissionStory('roles', 'review-new'),
  'settings-permissions-review-relaunch': permissionStory('agents', 'relaunch'),
  'settings-permissions-delete-role': permissionStory('roles', 'delete-role'),
  'settings-permissions-applied': permissionStory('roles', 'applied'),
  'settings-permissions-older': permissionStory('roles', 'older-machine'),
  'settings-permissions-other-machine': permissionStory('roles', 'other-machine'),
  'settings-permissions-agents': permissionStory('agents', 'populated'),
  'settings-permissions-agent': permissionStory('agents', 'staged'),
  'settings-permissions-agent-check': permissionStory('agents', 'check'),
  'settings-permissions-grants': permissionStory('grants', 'populated'),
  'settings-permissions-grants-empty': permissionStory('grants', 'empty'),
  'settings-permissions-grants-revoked': permissionStory('grants', 'revoked'),
  'settings-permissions-activity': permissionStory('activity', 'populated'),
  'settings-permissions-activity-why': permissionStory('activity', 'why'),
  'settings-permissions-activity-filters': permissionStory('activity', 'filters'),
  'settings-permissions-activity-filtered': permissionStory('activity', 'filtered'),
  'settings-permissions-activity-active': permissionStory('activity', 'active'),
  'settings-permissions-tools-off': permissionStory('activity', 'tools-off'),
  'settings-narrow-permissions-roles': permissionStory('roles', 'populated', NARROW),
  'settings-narrow-permissions-agents': permissionStory('agents', 'populated', NARROW),
  'settings-narrow-permissions-grants': permissionStory('grants', 'populated', NARROW),
  'settings-narrow-permissions-activity': permissionStory('activity', 'populated', NARROW),
  'settings-narrow-permissions-activity-filters': permissionStory('activity', 'filtered', NARROW),
  'settings-phone-permissions-roles': permissionStory('roles', 'populated', PHONE),
  'settings-phone-permissions-grants': permissionStory('grants', 'populated', PHONE),
  'settings-phone-permissions-activity': permissionStory('activity', 'populated', PHONE),
  'settings-phone-permissions-activity-filters': permissionStory('activity', 'filtered', PHONE),
  'settings-leave': permissionStory('roles', 'leave'),
  'settings-search': story('search', 'results'),
  'settings-search-none': story('search', 'nothing'),
  'settings-search-opened': story('search', 'opened'),
  'settings-phone': { size: PHONE },
  'settings-phone-general': { ...story('general', 'web'), size: PHONE },
  'settings-phone-appearance': { ...story('appearance', 'populated'), size: PHONE },
  'settings-phone-about': { ...story('about', 'web'), size: PHONE },
  'settings-phone-account': { ...story('account', 'web'), size: PHONE },
  'settings-phone-network': { ...story('network', 'owner'), size: PHONE },
  'settings-narrow-general': { ...story('general', 'mac'), size: NARROW },
  'settings-narrow-appearance': { ...story('appearance', 'populated'), size: NARROW },
  'settings-narrow-shortcuts': { ...story('shortcuts', 'populated'), size: NARROW },
  'settings-narrow-about': { ...story('about', 'mac'), size: NARROW },
  'settings-narrow-account': { ...story('account', 'populated'), size: NARROW },
  'settings-narrow-network': { ...story('network', 'owner'), size: NARROW },
  'settings-about-linux': story('about', 'populated'),
  'settings-about-preview': story('about', 'preview-kept'),
  'settings-account-web': story('account', 'web'),
  'settings-library': story('library', 'populated'),
  'settings-signed-out': story('general', 'mac'),
  'settings-signed-in-again': story('general', 'signed-in'),
  'settings-phone-machine': { story: 'screens-settings-machine--remote', size: PHONE },
  'settings-narrow-role': permissionStory('roles', 'role', NARROW),
  'settings-phone-role': permissionStory('roles', 'phone-role', PHONE),
  'settings-phone-agents': { story: 'screens-settings-agents--populated', size: PHONE },
};

const clockInstalled = new WeakSet();
const preview = '.settings-background-view';

async function captureTransition(window, scene, shot, id) {
  const { progress, returning } = scene.transition;
  const ready = () => window.locator(`${preview}:not([data-flow-progress])`).waitFor();
  const enter = window.getByRole('button', { name: 'View background', exact: true });
  const close = window.getByRole('button', { name: 'Close background', exact: true });

  if (returning) {
    await enter.click();
    await ready();
    await window.getByRole('button', { name: 'Night dunes', exact: true }).click();
    await window.getByRole('button', { name: 'Rose', exact: true }).click();
  }

  if (!clockInstalled.has(window)) {
    await window.clock.install();
    clockInstalled.add(window);
  }
  await window.clock.pauseAt((await window.evaluate(() => Date.now())) + 100);
  try {
    // Freeze the screenshot on a frame measured by the water animation's own progress.
    await (returning ? close : enter).dispatchEvent('click');
    let actual = 0;
    for (let i = 0; i < 80 && actual < progress; i++) {
      await window.clock.runFor(16);
      const phase = await window
        .locator(preview)
        .getAttribute('data-flow-progress', { timeout: 500 });
      if (phase === null) throw new Error(`No animated background transition for ${id}`);
      actual = Number(phase);
    }
    if (actual < progress) throw new Error(`Background transition stalled at ${actual} for ${id}`);
    await shot(id);
  } finally {
    await window.clock.resume();
  }
  if (!returning) {
    await ready();
    await close.click();
  }
  await window.locator(preview).waitFor({ state: 'detached' });
}

/** Drives one ready scene from the workbench and leaves Settings closed again. */
export async function captureSettings(
  { page: window, shot, dismiss },
  id,
  { openAccountSettings, settingsGone, motionAtRest },
) {
  const scene = SETTINGS_SCENES[id];
  await dismiss();
  const before = await window.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  if (scene.size) await window.setViewportSize(scene.size);
  await openAccountSettings(window);
  const settings = window.getByRole('region', { name: 'Settings', exact: true });
  const press = (name) => settings.getByRole('button', { name, exact: true }).click();
  // A phone opens on its list; a wide window opens on General.
  if (scene.page) await press(scene.page);
  if (scene.tab) await settings.getByRole('tab', { name: scene.tab, exact: true }).click();
  if (scene.press) await press(scene.press);
  if (scene.search)
    await settings.getByRole('combobox', { name: 'Search settings' }).fill(scene.search);
  await motionAtRest(window, id);
  await window.mouse.move(0, 0);
  if (scene.transition) await captureTransition(window, scene, shot, id);
  else await shot(id);
  const sections = settings.locator('.settings-page__up');
  if (await sections.isVisible()) await sections.click();
  await settings.getByRole('button', { name: 'Back to Conduit', exact: true }).click();
  if (scene.size) await window.setViewportSize(before);
  await settingsGone(window);
}

/** Fixture-backed Settings scenes use the same headless Storybook capture as the network scenes. */
export async function captureSettingsStories({ names, storybook, output, styleTheme }) {
  const scenes = Object.fromEntries(
    names.map((name) => {
      const scene = SETTINGS_SCENES[name];
      return [
        name,
        {
          storyId: scene.story,
          viewport: scene.size ?? WIDE,
          animations:
            /^(settings-(?:narrow-|phone-)?appearance|settings-background|settings-search)/.test(
              name,
            ) &&
            !name.includes('-still-') &&
            !name.endsWith('-reduced')
              ? 'on'
              : 'off',
          ...(scene.transition && {
            captureFrame: async (page, takePicture) => {
              let image;
              await captureTransition(
                page,
                scene,
                async () => {
                  image = await takePicture();
                },
                name,
              );
              return image;
            },
          }),
        },
      ];
    }),
  );
  await captureConduitNetwork({
    storybook,
    output,
    wanted: names,
    theme: 'dark',
    scenes,
    styleTheme: styleTheme || 'liquid-night',
    outputTheme: styleTheme || 'default',
    accessibility: false,
  });
}
