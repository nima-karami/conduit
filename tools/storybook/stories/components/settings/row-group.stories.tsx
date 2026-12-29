import type { Meta, StoryObj } from '@storybook/react-vite';
import { SetGroup } from '../../../../../packages/client/settings/rows';

const meta = {
  title: 'Components/Settings/Set group',
  component: SetGroup,
  args: { title: 'Editor', children: <p>Rows of the group</p> },
} satisfies Meta<typeof SetGroup>;
export default meta;

export const Default: StoryObj<typeof meta> = {};
