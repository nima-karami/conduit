import type { Meta, StoryObj } from '@storybook/react-vite';
import { useArgs } from 'storybook/preview-api';
import { fn } from 'storybook/test';
import { MdFindBar } from '../../../../../packages/client/markdown/md-find-bar';
import { LONG_TEXT } from '../../../fixtures/base';

const meta = {
  component: MdFindBar,
  title: 'Components/Editor/MdFindBar',
  parameters: { layout: 'centered' },
  render: function FindExample(args) {
    const [, updateArgs] = useArgs<typeof args>();
    return (
      <MdFindBar
        {...args}
        onQueryChange={(query) => {
          updateArgs({ query });
          args.onQueryChange(query);
        }}
      />
    );
  },
  args: {
    query: 'catalogue',
    ordinal: 2,
    count: 5,
    focusNonce: 0,
    onQueryChange: fn(),
    onNext: fn(),
    onPrev: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof MdFindBar>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Matches: Story = {};
export const Focused: Story = { args: { focusNonce: 1 } };
export const Empty: Story = { args: { query: '', ordinal: 0, count: 0 } };
export const LongUnmatchedQuery: Story = { args: { query: LONG_TEXT, ordinal: 0, count: 0 } };
