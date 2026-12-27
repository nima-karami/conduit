import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor } from 'storybook/test';
import { Start } from '../../../../../packages/client/start/start';

/** The start screen as the page's HTML holds it; `ready` is the app's side of it. */
function StartScreen({ app }: { app?: boolean }) {
  return (
    <>
      <div id="start">
        <img src="./logo.png" width={132} height={132} alt="" />
        <p>Control your agents from anywhere</p>
      </div>
      {app && <Start ready />}
    </>
  );
}

const meta = {
  component: StartScreen,
  title: 'Screens/Shell/Start',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof StartScreen>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Waiting: Story = {};

export const Reduced: Story = { globals: { reduceMotion: 'on' } };

export const TakenAway: Story = {
  args: { app: true },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('#start')).toBeNull());
  },
};
