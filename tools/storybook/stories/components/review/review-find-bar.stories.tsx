import type { Meta, StoryObj } from '@storybook/react-vite';
import { useRef } from 'react';
import { useArgs } from 'storybook/preview-api';
import { fn } from 'storybook/test';
import { ReviewFindBar } from '../../../../../packages/client/review/review-find-bar';
import { LONG_TEXT } from '../../../fixtures/base';

const meta = {
  component: ReviewFindBar,
  title: 'Components/Review/ReviewFindBar',
  parameters: { layout: 'centered' },
  render: function FindExample(args) {
    const inputRef = useRef<HTMLInputElement>(null);
    const [, updateArgs] = useArgs<typeof args>();
    return (
      <ReviewFindBar
        {...args}
        inputRef={inputRef}
        onQueryChange={(query) => {
          updateArgs({ query });
          args.onQueryChange(query);
        }}
        onToggleCase={() => {
          updateArgs({ caseSensitive: !args.caseSensitive });
          args.onToggleCase();
        }}
      />
    );
  },
  args: {
    query: 'redirect',
    caseSensitive: false,
    ordinal: 2,
    count: 7,
    capped: false,
    partial: null,
    loading: false,
    focusNonce: 0,
    inputRef: { current: null },
    onQueryChange: fn(),
    onToggleCase: fn(),
    onNext: fn(),
    onPrev: fn(),
    onSearchAll: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof ReviewFindBar>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Matches: Story = {};
export const Focused: Story = { args: { focusNonce: 1, caseSensitive: true } };
export const Empty: Story = { args: { query: '', count: 0, ordinal: 0 } };
export const NoMatches: Story = { args: { query: LONG_TEXT, count: 0, ordinal: 0 } };
export const Partial: Story = { args: { partial: 'in 3 of 12 files' } };
export const Loading: Story = { args: { partial: 'in 3 of 12 files', loading: true } };
export const Capped: Story = { args: { capped: true, count: 5000 } };
