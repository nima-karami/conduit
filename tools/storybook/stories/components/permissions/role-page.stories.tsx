import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { RolePage } from '../../../../../packages/client/permissions/role-page';
import { WORKER_PROFILE } from '../../../../../packages/workspace/conduit-mcp/policy-profiles';
import { catalogueProfile } from '../../../fixtures/permissions';

const meta = {
  component: RolePage,
  title: 'Components/Permissions/Role page',
  args: {
    profile: catalogueProfile,
    usage: 1,
    unsaved: false,
    readOnly: false,
    libraryHere: false,
    onBack: fn(),
    onShowAgents: fn(),
    onDuplicate: fn(),
    onDelete: fn(),
    onChange: fn(() => true),
  },
} satisfies Meta<typeof RolePage>;
export default meta;

export const Custom: StoryObj<typeof meta> = {};
export const BuiltIn: StoryObj<typeof meta> = { args: { profile: WORKER_PROFILE } };
