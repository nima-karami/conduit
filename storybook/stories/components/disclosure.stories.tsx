import type { Meta, StoryObj } from '@storybook/react-vite';

import { Disclosure } from '../../../webview/components/disclosure';
import { LONG_TEXT } from '../../fixtures/base';

const meta = {
  title: 'Primitives/Disclosure',
  component: Disclosure,
  parameters: { layout: 'centered' },

  args: {
    label: 'Workspace details',
    children: <p>The review branch contains three changed files.</p>,
  },
} satisfies Meta<typeof Disclosure>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Closed: Story = {};
export const Open: Story = { args: { open: true } };
export const LongLabel: Story = { args: { label: LONG_TEXT, open: true } };
