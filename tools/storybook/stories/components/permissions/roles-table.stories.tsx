import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { RolesTable } from '../../../../../packages/client/permissions/roles-table';
import { settingsPolicy } from '../../../fixtures/screens-settings';

const meta = {
  component: RolesTable,
  title: 'Components/Permissions/Roles table',
  args: {
    policy: settingsPolicy,
    saved: settingsPolicy,
    selectedId: null,
    select: fn(),
    stage: () => true,
    drop: fn(),
    readOnly: false,
    libraryHere: false,
    onViewAgents: fn(),
  },
} satisfies Meta<typeof RolesTable>;
export default meta;

export const Populated: StoryObj<typeof meta> = {};
