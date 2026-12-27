import type { Meta, StoryObj } from '@storybook/react-vite';
import { useRef, useState } from 'react';
import { expect, userEvent, waitFor } from 'storybook/test';
import { MotionStage } from '../../../../packages/client/motion/stage';
import { useSurface } from '../../../../packages/client/motion/surfaces';

function Pane({
  id,
  home,
  left,
  width,
}: {
  id: string;
  home?: string;
  left: number;
  width: number;
}) {
  const pane = useRef<HTMLDivElement>(null);
  useSurface(pane, { id, layer: 'page', home });
  return (
    <div
      ref={pane}
      style={{
        position: 'absolute',
        inset: `60px auto 16px ${left}px`,
        width,
        padding: 16,
        border: '1px solid var(--border)',
        borderRadius: 'var(--r-panel)',
        background: 'var(--panel)',
        boxShadow: 'var(--elev-1)',
      }}
    >
      {id}
    </div>
  );
}

function Panes() {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ height: 420 }}>
      <MotionStage />
      <button type="button" className="btn" onClick={() => setOpen(!open)}>
        {open ? 'Close' : 'Open'}
      </button>
      <Pane id="main" left={16} width={open ? 420 : 660} />
      {open && <Pane id="side" home="main" left={447} width={229} />}
    </div>
  );
}

/** The side panel parts from the main one, and closes into it again. Without a GPU, or with less motion, it is just there. */
const meta = {
  title: 'Surfaces/Motion stage',
  component: MotionStage,
  render: () => <Panes />,
} satisfies Meta<typeof MotionStage>;
export default meta;

export const TwoPanels: StoryObj<typeof meta> = {
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Open' }));
    await canvas.findByText('side');
    await waitFor(
      () => expect(canvasElement.ownerDocument.querySelector('[data-moving]')).toBeNull(),
      { timeout: 5000 },
    );
  },
};
