import type { Meta, StoryObj } from '@storybook/react-vite';
import { type ReactNode, useLayoutEffect, useState } from 'react';
import { expect, waitFor } from 'storybook/test';
import { Start } from '../../../../packages/client/start/start';

/** The start screen is in the page's own HTML, before the app: React must not own it here either. */
function Page({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState(false);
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
      <p>The app</p>
      {shown && children}
    </>
  );
}

const gone = () =>
  waitFor(() => expect(document.getElementById('start')).toBeNull(), { timeout: 3000 });

const meta = {
  title: 'Primitives/Start',
  component: Start,
  decorators: [
    (Story) => (
      <Page>
        <Story />
      </Page>
    ),
  ],
} satisfies Meta<typeof Start>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Ready: Story = { args: { ready: true }, play: gone };
/** It gives the app a moment, and then goes without waiting for its sessions. */
export const NotReadyInTime: Story = { args: { ready: false }, play: gone };
