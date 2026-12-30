/**
 * One scene per Settings picture of the approved look (design/reference/liquid-night), named alike.
 * A scene whose state the app doesn't have yet names the slice that brings it.
 * see docs/plans/2026-12-29-settings.plan.md
 */

const PHONE = { width: 390, height: 876 };

const page = (name, rest) => ({ page: name, ...rest });
const permissions = (tab) => page('Permissions', { tab });
const pending = (slice) => ({ pending: slice });

export const SETTINGS_SCENES = {
  // The capture harness is signed out, where neither page is in the list.
  'settings-account': pending('6'),
  'settings-network': pending('6'),
  'settings-network-member': pending('6'),
  'settings-network-offered': pending('6'),

  'settings-general': page('General'),
  'settings-general-windows': page('General'),
  'settings-general-linux': page('General'),
  'settings-appearance': page('Appearance'),
  'settings-appearance-changed': pending('4'),
  'settings-appearance-reduced': pending('4'),
  'settings-shortcuts': page('Shortcuts'),
  'settings-shortcuts-recording': pending('5'),
  'settings-shortcuts-clash': pending('5'),
  'settings-about': page('About'),
  'settings-about-ready': pending('5'),
  'settings-about-web': pending('5'),
  'settings-release-notes': page('About', { press: 'Release notes' }),
  'settings-machine': page('Machine'),
  'settings-machine-remote-access': pending('7'),
  'settings-machine-offline': pending('7'),
  'settings-machine-pick': pending('7'),
  'settings-agents': page('Agents'),
  'settings-agents-review': pending('8'),
  'settings-agents-file': pending('8'),
  'settings-permissions-roles': permissions('Roles'),
  'settings-permissions-role': pending('10'),
  'settings-permissions-role-builtin': pending('10'),
  'settings-permissions-new-role': pending('10'),
  'settings-permissions-staged': pending('11'),
  'settings-permissions-review': pending('11'),
  'settings-permissions-delete-role': pending('10'),
  'settings-permissions-agents': permissions('Agents'),
  'settings-permissions-agent': pending('11'),
  'settings-permissions-grants': permissions('Grants'),
  'settings-permissions-grants-empty': permissions('Grants'),
  'settings-permissions-activity': permissions('Activity'),
  'settings-permissions-activity-why': pending('11'),
  'settings-search': { search: 'mo' },
  'settings-search-none': { search: 'zebra' },
  'settings-phone': { size: PHONE },
  'settings-phone-general': page('General', { size: PHONE }),
  'settings-phone-machine': page('Machine', { size: PHONE }),
  'settings-phone-role': pending('10'),
  'settings-phone-agents': page('Agents', { size: PHONE }),
};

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
  await shot(id);
  await settings.getByRole('button', { name: 'Back to Conduit', exact: true }).click();
  if (scene.size) await window.setViewportSize(before);
  await settingsGone(window);
}
