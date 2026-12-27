import type { Meta, StoryObj } from '@storybook/react-vite';

/** The start screen as the page's HTML holds it. Primitives/Start has the app's side of it. */
function StartScreen() {
  return (
    <div id="start">
      <img src="./logo.png" width={132} height={132} alt="" />
      <p>Control your agents from anywhere</p>
    </div>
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
