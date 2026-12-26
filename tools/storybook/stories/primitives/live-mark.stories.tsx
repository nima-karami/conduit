import type { ResolvedSessionIcon } from '@conduit/workspace/session-icon';
import type { Meta, StoryObj } from '@storybook/react-vite';

import { LiveMark, type MarkState } from '../../../../packages/client/agent-marks/live-mark';

const STATES: MarkState[] = ['working', 'needs_you', 'idle', 'done', 'offline', 'ended'];
const PROGRAMS: [string, ResolvedSessionIcon][] = [
  ['Claude Code', { type: 'kind', kind: 'claude' }],
  ['Codex', { type: 'kind', kind: 'codex' }],
  ['OpenCode', { type: 'kind', kind: 'opencode' }],
  ['Cursor', { type: 'kind', kind: 'cursor' }],
  ['Gemini', { type: 'kind', kind: 'gemini' }],
  ['Agent', { type: 'kind', kind: 'agent' }],
  ['Terminal', { type: 'kind', kind: 'terminal' }],
  ['PowerShell', { type: 'kind', kind: 'powershell' }],
  ['Picked', { type: 'lucide', name: 'bot' }],
];

function Sheet({ size }: { size: number }) {
  return (
    <table style={{ borderSpacing: '24px 16px' }}>
      <thead>
        <tr>
          <th />
          {STATES.map((state) => (
            <th key={state}>{state}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {PROGRAMS.map(([name, icon]) => (
          <tr key={name}>
            <th style={{ textAlign: 'left' }}>{name}</th>
            {STATES.map((state) => (
              <td key={state} style={{ textAlign: 'center' }}>
                <LiveMark icon={icon} state={state} size={size} />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const meta = {
  title: 'Primitives/LiveMark',
  component: LiveMark,
  args: { icon: PROGRAMS[0][1], state: 'working', size: 24 },
} satisfies Meta<typeof LiveMark>;

export default meta;

type Story = StoryObj<typeof meta>;

export const One: Story = {};
export const AllProgramsAndStates: Story = { render: () => <Sheet size={24} /> };
export const Large: Story = { render: () => <Sheet size={48} /> };
