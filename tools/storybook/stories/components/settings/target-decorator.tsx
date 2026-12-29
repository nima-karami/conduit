import type { Decorator } from '@storybook/react-vite';
import { SettingsTargetProvider } from '../../../../../packages/client/settings/settings-target';

/** This computer's values, as the pages of a machine read them. */
export const onThisComputer: Decorator = (Story) => (
  <SettingsTargetProvider machineId={null}>
    <Story />
  </SettingsTargetProvider>
);
