import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { RemoteSettingsPage } from '../../../../../packages/client/settings/machine-page';
import { onThisComputer } from './target-decorator';

const meta = {
  title: 'Components/Settings/Remote settings page',
  component: RemoteSettingsPage,
  decorators: [onThisComputer],
  args: {
    page: 'machine',
    permissionsTab: 'roles',
    onPermissionsTabChange: fn(),
    onOpenLibrary: fn(),
    titleRef: { current: null },
    registerBack: fn(),
    onDraftDirty: fn(),
    sessions: [],
    activityScope: {},
    exceptionSeed: null,
    onFocusAgentSpent: fn(),
    onFocusCliSpent: fn(),
    onOpenMachine: fn(),
  },
} satisfies Meta<typeof RemoteSettingsPage>;
export default meta;

export const Default: StoryObj<typeof meta> = {};
