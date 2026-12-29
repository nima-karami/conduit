import type { Meta, StoryObj } from '@storybook/react-vite';
import { Section } from '../../../../../packages/client/settings/rows';

const meta = {
  title: 'Components/Settings/Section',
  component: Section,
  args: { title: 'Word wrap', children: <span>On</span> },
} satisfies Meta<typeof Section>;
export default meta;

export const Default: StoryObj<typeof meta> = {};
