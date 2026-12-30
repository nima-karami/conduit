import type { Decorator } from '@storybook/react-vite';
import { SettingsTargetProvider } from '../../../../../packages/client/settings/settings-target';
import { NetworkStoreContext } from '../../../../../packages/client/shell/seams';
import { createStoryStore } from '../../../fixtures/network-store';

const store = createStoryStore();

/** This computer's values, as the pages of a machine read them. */
export const onThisComputer: Decorator = (Story) => (
  <NetworkStoreContext value={store}>
    <SettingsTargetProvider machineId={null}>
      <Story />
    </SettingsTargetProvider>
  </NetworkStoreContext>
);
