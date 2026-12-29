import type { Meta, StoryObj } from '@storybook/react-vite';
import { useArgs } from 'storybook/preview-api';
import { fn } from 'storybook/test';
import { TermSearchBar } from '../../../../../packages/client/terminal/term-search-bar';
import { LONG_TEXT } from '../../../fixtures/base';

const meta = {
  title: 'Components/Agents/TermSearchBar',
  component: TermSearchBar,
  parameters: { layout: 'centered' },
  render: function FindExample(args) {
    const [, update] = useArgs<typeof args>();
    return (
      <TermSearchBar
        {...args}
        onQueryChange={(query) => {
          update({ query });
          args.onQueryChange(query);
        }}
      />
    );
  },
  args: { query: '', onQueryChange: fn(), onNext: fn(), onPrev: fn(), onClose: fn() },
} satisfies Meta<typeof TermSearchBar>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};
export const Query: Story = { args: { query: 'catalogue.ts' } };
export const LongQuery: Story = { args: { query: LONG_TEXT } };
export const LineNotFound: Story = { args: { query: 'ECONNREFUSED', note: 'Line not found' } };
