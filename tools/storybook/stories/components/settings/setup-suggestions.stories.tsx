import type { Meta, StoryObj } from '@storybook/react-vite';
import { SetupSuggestions } from '../../../../../packages/client/settings/sections/agents';
import { onThisComputer } from './target-decorator';

const meta = {
  title: 'Components/Settings/Setup suggestions',
  component: SetupSuggestions,
  decorators: [onThisComputer],
  args: {},
} satisfies Meta<typeof SetupSuggestions>;
export default meta;

export const Default: StoryObj<typeof meta> = {};
