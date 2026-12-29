import type { Meta, StoryObj } from '@storybook/react-vite';
import { type CSSProperties, useRef, useState } from 'react';
import { TerminalWater } from '../../../../../packages/client/loading/terminal-water';

const meta = {
  title: 'Components/Terminal/TerminalWater',
  component: TerminalWater,
  parameters: { layout: 'centered' },
} satisfies Meta<typeof TerminalWater>;
export default meta;
type Story = StoryObj<typeof meta>;

function Pane({ narrow = false }: { narrow?: boolean }) {
  const [ready, setReady] = useState(false);
  const terminal = useRef(null);
  return (
    <div>
      <button type="button" className="btn" onClick={() => setReady(!ready)}>
        {ready ? 'Reconnect' : 'Show output'}
      </button>
      <div
        className="termwrap"
        style={
          {
            width: narrow ? 220 : 720,
            height: 390,
            maxWidth: '90vw',
            marginTop: 12,
            ...(narrow && {
              '--term-bg': '#f4eee4',
              '--term-surface': 'var(--term-bg)',
              '--text': '#292221',
              colorScheme: 'light',
            }),
          } as CSSProperties
        }
      >
        <pre style={{ margin: 16 }}>
          {ready && '$ npm test\n\nRunning tests…\n✓ All tests passed\n\n$'}
        </pre>
        <TerminalWater phase={ready ? 'output' : 'waiting'} terminal={terminal} />
      </div>
    </div>
  );
}

const args = { phase: 'waiting', terminal: { current: null } } as const;
export const Connecting: Story = { args, render: () => <Pane /> };
export const NarrowSplit: Story = { args, render: () => <Pane narrow /> };
