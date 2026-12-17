import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import type { AgentRow } from '../../../webview/components/permissions-agents-list';
import { PermissionsAgentsList } from '../../../webview/components/permissions-agents-list';
import { demoActiveSessionId, LONG_TEXT } from '../../fixtures/base';
import { workshopLink } from '../../fixtures/links';
import { cataloguePolicy, catalogueProfile } from '../../fixtures/permissions';
import { workshop } from '../../fixtures/settings-machines';

const agent: AgentRow = {
  point: { kind: 'session', sessionId: demoActiveSessionId },
  key: `session:${demoActiveSessionId}`,
  title: 'Catalogue review',
  subtitle: 'Codex · Orchard desk',
  profile: catalogueProfile,
  changes: 2,
};
const controller: AgentRow = {
  point: { kind: 'peer', machineId: 'orchard-desk' },
  key: 'peer:orchard-desk',
  title: 'Orchard desk',
  subtitle: 'Controller',
  profile: catalogueProfile,
  changes: 0,
  driveLink: { ...workshopLink, transport: 'tls', state: 'up', controller: true },
};
const meta = {
  component: PermissionsAgentsList,
  title: 'Components/Permissions/Agents list',

  args: {
    rows: [agent, controller],
    profiles: cataloguePolicy.profiles,
    selectedKey: null,
    readOnly: false,
    newAgentRole: 'worker',
    onNewAgentRole: fn(),
    onSelect: fn(),
    onRoleChange: fn(),
  },
} satisfies Meta<typeof PermissionsAgentsList>;
export default meta;

type Story = StoryObj<typeof meta>;

export const AgentsAndDefaults: Story = {
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('combobox', { name: 'Role for Orchard desk' })).toBeDisabled(),
};
export const NoAgents: Story = { args: { rows: [] } };
export const Selected: Story = { args: { selectedKey: agent.key } };
export const RemoteController: Story = {
  args: { machineName: workshop.name, showControllers: true, sessionRulesWritable: true },
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('combobox', { name: 'Role for Orchard desk' })).toBeEnabled(),
};
export const OlderPeer: Story = {
  args: { machineName: workshop.name, showControllers: true, sessionRulesWritable: false },
};
export const ReadOnly: Story = { args: { readOnly: true } };
export const LongAgentName: Story = { args: { rows: [{ ...agent, title: LONG_TEXT }] } };
