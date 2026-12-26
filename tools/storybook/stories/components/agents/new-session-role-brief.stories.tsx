import type { Meta, StoryObj } from '@storybook/react-vite';
import { useReducer } from 'react';
import { fn } from 'storybook/test';
import { NewSessionRoleBrief } from '../../../../../packages/client/new-session/new-session-role-brief';
import {
  initialBriefState,
  reduceBrief,
} from '../../../../../packages/client/new-session/role-brief-state';
import { LONG_TEXT } from '../../../fixtures/base';

const ready = {
  ...initialBriefState(),
  preview: 'ready',
  supported: true,
  agentHas: true,
  agentFirstLine: 'Review catalogue imports',
  agentPath: '/demo/compass/brief.md',
  mode: 'agent',
} satisfies ReturnType<typeof initialBriefState>;
const meta = {
  title: 'Components/Agents/NewSessionRoleBrief',
  component: NewSessionRoleBrief,
  parameters: { layout: 'centered' },
  render: function BriefExample(args) {
    const [state, dispatch] = useReducer(reduceBrief, args.state);
    return (
      <NewSessionRoleBrief
        {...args}
        state={state}
        dispatch={(action) => {
          dispatch(action);
          args.dispatch(action);
        }}
      />
    );
  },
  args: { state: ready, dispatch: fn(), onBrowse: fn() },
} satisfies Meta<typeof NewSessionRoleBrief>;
export default meta;
type Story = StoryObj<typeof meta>;

export const AgentDefault: Story = {};
export const TextDraft: Story = { args: { state: { ...ready, mode: 'text', text: LONG_TEXT } } };
export const FileChecking: Story = {
  args: {
    state: { ...ready, mode: 'file', path: '/demo/compass/brief.md', probe: { phase: 'checking' } },
  },
};
export const PreviewFailed: Story = {
  args: { state: { ...initialBriefState(), preview: 'failed' } },
};
/** In a browser: a button, since a browser never sees a path. */
export const FileInBrowser: Story = {
  args: {
    state: { ...ready, mode: 'file', probe: { phase: 'error', error: 'brief-too-large' } },
    onFile: fn(),
  },
};
