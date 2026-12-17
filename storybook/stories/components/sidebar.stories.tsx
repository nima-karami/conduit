import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { fn } from 'storybook/test';
import { defaultSidebarUi } from '../../../src/sidebar-state';
import { DEFAULT_AGENTS_VIEW, DEFAULT_SPACES_VIEW } from '../../../src/sidebar-view';
import { Sidebar } from '../../../webview/components/sidebar';
import { SidebarTreeProvider } from '../../../webview/sidebar-tree-state';
import { linkedMachine } from '../../fixtures/agents';
import { demoActiveSessionId, demoAgents, demoProjects, demoSessions } from '../../fixtures/base';
import { offlineRemoteSession } from '../../fixtures/shell';

const meta = {
  title: 'Components/Agents/Sidebar',
  component: Sidebar,
  parameters: { layout: 'fullscreen' },
  render: function SidebarExample(args) {
    const [ui, updateUi] = useState(defaultSidebarUi);
    const [agentsView, setAgentsView] = useState(DEFAULT_AGENTS_VIEW);
    const [spacesView, setSpacesView] = useState(DEFAULT_SPACES_VIEW);
    return (
      <div style={{ width: 300, height: '100vh', display: 'flex' }}>
        <SidebarTreeProvider
          value={{
            ui,
            updateUi,
            hydrated: args.sessionsLoaded !== false,
            agentsView,
            spacesView,
            setAgentsView,
            setSpacesView,
            runtime: { seen: {}, stateSince: {} },
            askSessionIds: new Set(),
            bindings: {},
            filterRequest: 0,
            requestFilter: fn(),
            reportVisibleIds: fn(),
          }}
        >
          <Sidebar {...args} />
        </SidebarTreeProvider>
      </div>
    );
  },
  args: {
    sessions: demoSessions,
    projects: demoProjects,
    agents: demoAgents,
    activeId: demoActiveSessionId,
    windowCount: 1,
    onSelect: fn(),
    onNew: fn(),
    onKill: fn(),
    onCloseAll: fn(),
    onCloseAllStale: fn(),
    onRename: fn(),
    onRelaunch: fn(),
    onOpenSettings: fn(),
    onNewInProject: fn(),
    onOpenBoard: fn(),
    onConfirm: fn(),
    onSetRenaming: fn(),
    mcpBadges: {},
    mcpNotConnected: {},
    mcpEnabled: true,
    remoteRows: [],
    linksPanel: null,
    activeRemoteId: null,
    onSelectRemote: fn(),
    onMoveSession: fn(async () => {}),
  },
} satisfies Meta<typeof Sidebar>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Populated: Story = {};
export const Empty: Story = { args: { sessions: [], projects: [], activeId: undefined } };
export const Hydrating: Story = { ...Empty, args: { ...Empty.args, sessionsLoaded: false } };
export const OfflineLinkedAgent: Story = {
  args: { remoteRows: [offlineRemoteSession], machines: [{ ...linkedMachine, state: 'down' }] },
};
export const SelectedRemoteAgent: Story = {
  args: {
    remoteRows: [{ ...offlineRemoteSession, machineState: 'up' }],
    activeRemoteId: offlineRemoteSession.id,
    machines: [linkedMachine],
  },
};
