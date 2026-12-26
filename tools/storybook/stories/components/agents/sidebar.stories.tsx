import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { fn } from 'storybook/test';
import { Sidebar } from '../../../../../packages/client/sessions/sidebar';
import { SidebarTreeProvider } from '../../../../../packages/client/sessions/sidebar-tree-state';
import { defaultSidebarUi } from '../../../../../packages/workspace/sidebar-state';
import {
  DEFAULT_AGENTS_VIEW,
  DEFAULT_SPACES_VIEW,
} from '../../../../../packages/workspace/sidebar-view';
import {
  demoActiveSessionId,
  demoAgents,
  demoProjects,
  demoSessions,
} from '../../../fixtures/base';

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
    onNewInProject: fn(),
    onConfirm: fn(),
    onSetRenaming: fn(),
    mcpBadges: {},
    mcpNotConnected: {},
    mcpEnabled: true,
    onMoveSession: fn(async () => {}),
  },
} satisfies Meta<typeof Sidebar>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Populated: Story = {};
export const Empty: Story = { args: { sessions: [], projects: [], activeId: undefined } };
export const Hydrating: Story = { ...Empty, args: { ...Empty.args, sessionsLoaded: false } };
/** Desktop while nobody is signed in: the way in is at the foot. */
