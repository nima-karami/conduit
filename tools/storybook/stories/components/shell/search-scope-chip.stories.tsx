import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { SearchScopeChip } from '../../../../../packages/client/search/search-scope-chip';
import { LONG_TEXT } from '../../../fixtures/base';

const meta = {
  title: 'Components/Shell/Search scope chip',
  component: SearchScopeChip,
  decorators: [
    (Story) => (
      <div className="search" style={{ width: 340 }}>
        <Story />
      </div>
    ),
  ],
  args: { scope: 'repo', repoLabel: 'Orchard catalogue', onPick: fn() },
} satisfies Meta<typeof SearchScopeChip>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Repository: Story = {};
export const Tracked: Story = { args: { scope: 'tracked' } };
export const Everything: Story = { args: { scope: 'everything' } };
export const LongRepoName: Story = { args: { repoLabel: LONG_TEXT } };
export const DisabledRepoOption: Story = {
  args: { scope: 'everything', repoLabel: undefined },
  play: async ({ canvas }) => {
    const chip = canvas.getByRole('button');
    await userEvent.tab();
    await expect(chip).toHaveFocus();
    await userEvent.keyboard('{Enter}');
  },
};

export const OpenScopeMenu: Story = {
  play: async ({ canvas }) => {
    const chip = canvas.getByRole('button');
    await userEvent.click(chip);
    await expect(chip).toHaveAttribute('aria-expanded', 'true');
  },
};
