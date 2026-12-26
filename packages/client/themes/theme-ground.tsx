import { themeById, themeOptionValues } from '@conduit/workspace/themes';
import type { JSX } from 'react';
import { useSettingsIfProvided } from '../settings/settings';
import { SceneGround } from './scene-ground';

/** The chosen theme's scene, behind whatever page is on top. */
export function ThemeGround(): JSX.Element {
  const settings = useSettingsIfProvided()?.settings;
  const theme = themeById(settings?.theme);
  return (
    <SceneGround
      themeId={theme.id}
      options={themeOptionValues(theme, settings?.themeOptions ?? {})}
      reduceMotion={settings?.reduceMotion ?? false}
    />
  );
}
