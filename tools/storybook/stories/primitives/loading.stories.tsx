import type { Meta, StoryObj } from '@storybook/react-vite';
import { type CSSProperties, type ReactNode, useState } from 'react';
import { expect, userEvent, waitFor } from 'storybook/test';
import { Loading } from '../../../../packages/client/loading/loading';
import type { Kind } from '../../../../packages/client/loading/skeleton';

const KINDS: Kind[] = [
  'code',
  'review',
  'rows',
  'history',
  'changes',
  'folders',
  'text',
  'picture',
  'page',
  'settings',
];

const NAMES = ['Checkout refactor', 'Payment tests', 'Cart page', 'Search index'];
const list = (names: string[]) => (
  <div>
    {names.map((name) => (
      <div key={name} style={{ height: 40, padding: '0 16px', lineHeight: '40px' }}>
        {name}
      </div>
    ))}
  </div>
);

const panel: CSSProperties = {
  display: 'flex',
  width: 480,
  height: 320,
  border: '1px solid var(--border)',
  borderRadius: 12,
  overflow: 'hidden',
};

const meta = {
  title: 'Primitives/Loading',
  component: Loading,
  args: { ready: false, kind: 'rows', label: 'Loading sessions', children: list(NAMES) },
  render: (args) => (
    <div style={panel}>
      <Loading {...args} />
    </div>
  ),
} satisfies Meta<typeof Loading>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Hold: Story = {};
export const Ready: Story = { args: { ready: true } };

export const EveryKind: Story = {
  render: () => (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 24 }}>
      {KINDS.map((kind) => (
        <figure key={kind} style={{ margin: 0 }}>
          <figcaption>{kind}</figcaption>
          <div style={panel}>
            <Loading ready={false} kind={kind} label={`Loading ${kind}`}>
              {null}
            </Loading>
          </div>
        </figure>
      ))}
    </div>
  ),
};

function Replay({ kind, children }: { kind: Kind; children: ReactNode }) {
  const [ready, setReady] = useState(false);
  return (
    <>
      <button type="button" className="btn" onClick={() => setReady(!ready)}>
        {ready ? 'Wait again' : 'Load'}
      </button>
      <div style={panel}>
        <Loading ready={ready} kind={kind} label="Loading">
          {children}
        </Loading>
      </div>
    </>
  );
}

const arrives = (kind: Kind, names: string[]): Story => ({
  render: () => <Replay kind={kind}>{list(names)}</Replay>,
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Load' }));
    await canvas.findByText(names[0]);
    await waitFor(() => expect(canvasElement.querySelector('canvas')).toBeNull());
  },
});

export const Shorter: Story = arrives('rows', NAMES.slice(0, 1));
export const Longer: Story = arrives(
  'rows',
  Array.from({ length: 14 }, (_, i) => `${NAMES[i % NAMES.length]} ${i + 1}`),
);
export const Different: Story = arrives('code', NAMES);

/** A still, blurred skeleton, and a short fade to the content. */
export const Reduced: Story = { ...arrives('rows', NAMES), globals: { reduceMotion: 'on' } };
