import type { Meta, StoryObj } from '@storybook/react-vite';
import { userEvent } from 'storybook/test';
import { useMenuButton } from '../../../../packages/client/components/menu-button';
import { Seam } from '../../../../packages/client/components/seam';

function MoreMenu() {
  const more = useMenuButton(() => [
    { label: 'Manual', current: true, onClick: () => {} },
    { label: 'Name', onClick: () => {} },
    { label: 'Hide empty spaces', onClick: () => {} },
  ]);
  return (
    <>
      <button type="button" className="btn" {...more.trigger}>
        More
      </button>
      {more.menu}
    </>
  );
}

const meta = {
  title: 'Primitives/Seam',
  component: Seam,
  parameters: { layout: 'centered' },
} satisfies Meta<typeof Seam>;

export default meta;

/** Wider than its button, the menu has a shoulder beside it. */
export const UnderAButton: StoryObj = {
  render: () => <MoreMenu />,
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'More' }));
  },
};
