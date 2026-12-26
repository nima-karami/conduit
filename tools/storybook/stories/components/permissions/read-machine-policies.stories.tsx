import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect } from 'storybook/test';
import {
  type MachinePolicies,
  ReadMachinePolicies,
} from '../../../../../packages/client/permissions/machine-policies';
import { sessionPolicy } from '../../../../../packages/client/permissions/session-policy';
import { sessionPermissionSummary } from '../../../../../packages/client/sessions/session-menu';
import { qualify } from '../../../../../packages/workspace/contracts/machine-id';
import { demoActiveSessionId } from '../../../fixtures/base';
import {
  createStoryStore,
  useMachineConfigs,
  WORKSTATION,
  withStore,
} from '../../../fixtures/network-store';
import { catalogueRules } from '../../../fixtures/permissions';

const session = { id: qualify(WORKSTATION, demoActiveSessionId) };

const meta = {
  component: ReadMachinePolicies,
  title: 'Components/Permissions/Read machine policies',
  decorators: [withStore(createStoryStore())],
  // It draws nothing itself; what it reads is what the session bar shows.
  render: function Render({ sessions }) {
    const [policies, onRead] = useState<MachinePolicies>(new Map());
    const policy = sessionPolicy(session.id, undefined, policies);
    return (
      <>
        <ReadMachinePolicies sessions={sessions} onRead={onRead} />
        <p>{sessionPermissionSummary(policy, session.id)?.roleName}</p>
      </>
    );
  },
  args: { sessions: [session], onRead() {} },
} satisfies Meta<typeof ReadMachinePolicies>;
export default meta;

export const RoleOnAnotherMachine: StoryObj<typeof meta> = {
  beforeEach: useMachineConfigs(catalogueRules),
  play: async ({ canvas }) => expect(await canvas.findByText('Worker')).toBeVisible(),
};
