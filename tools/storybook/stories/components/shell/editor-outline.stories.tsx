import type { Meta, StoryObj } from '@storybook/react-vite';
import type { CSSProperties } from 'react';
import { EditorOutline } from '../../../../../packages/client/shell/editor-outline';

const PLACE = {
  height: '100vh',
  '--story-left': '280px',
  '--story-right': '320px',
} as CSSProperties;

const meta = {
  title: 'Components/Shell/EditorOutline',
  component: EditorOutline,
  parameters: { layout: 'fullscreen' },
  args: {
    sides: [
      { region: 'sessions', widthVar: '--story-left' },
      { region: 'center', widthVar: '--story-center' },
      { region: 'explorer', widthVar: '--story-right' },
    ],
    agent: true,
  },
  render: (args) => (
    <div className="views" style={PLACE}>
      <div className="workbench">
        <EditorOutline {...args} />
      </div>
    </div>
  ),
} satisfies Meta<typeof EditorOutline>;
export default meta;
type Story = StoryObj<typeof meta>;

export const WithAnAgent: Story = {};
export const NoAgent: Story = { args: { agent: false } };
