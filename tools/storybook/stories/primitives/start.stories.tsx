import type { Meta, StoryObj } from '@storybook/react-vite';
import { useLayoutEffect, useState } from 'react';
import { expect, userEvent, waitFor } from 'storybook/test';
import { Start } from '../../../../packages/client/start/start';

/** The start screen is in the page's own HTML, so React must not own it here either. */
function Page({ ready }: { ready: boolean }) {
  const [shown, setShown] = useState(false);
  const [done, setDone] = useState(ready);
  useLayoutEffect(() => {
    const screen = document.createElement('div');
    screen.id = 'start';
    const picture = document.createElement('img');
    Object.assign(picture, { src: './logo.png', width: 132, height: 132, alt: '' });
    const line = document.createElement('p');
    line.textContent = 'Control your agents from anywhere';
    screen.append(picture, line);
    document.body.append(screen);
    setShown(true);
    return () => screen.remove();
  }, []);
  return (
    <>
      <button type="button" className="btn" onClick={() => setDone(true)}>
        Sessions are here
      </button>
      {shown && done && <Start ready />}
    </>
  );
}

const meta = {
  title: 'Primitives/Start',
  component: Page,
  args: { ready: false },
} satisfies Meta<typeof Page>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Waiting: Story = {
  play: async () => {
    await expect(document.getElementById('start')).toBeVisible();
  },
};
/** Not a page's first start, so it fades. It never takes a press from what is under it. */
export const Leaves: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Sessions are here' }));
    await waitFor(() => expect(document.getElementById('start')).toBeNull(), { timeout: 3000 });
  },
};
