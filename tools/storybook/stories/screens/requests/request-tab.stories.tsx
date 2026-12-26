import type { Meta } from '@storybook/react-vite';
import { App } from '../../../../../packages/client/app';
import { answerRequest, openRequestTab, requestHost } from '../../../fixtures/screens-people';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Request tab',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

export const Populated = screenStory('request-tab/populated', {
  host: requestHost(),
  open: [openRequestTab],
  settled: '.reqtpl-tab',
});

export const AnsweredElsewhere = screenStory('request-tab/answered-elsewhere', {
  host: requestHost('answered'),
  open: [openRequestTab, answerRequest('answered')],
  settled: '.reqtpl-tab .reqtpl-ended',
});

export const Withdrawn = screenStory('request-tab/withdrawn', {
  host: requestHost('withdrawn'),
  open: [openRequestTab, answerRequest('withdrawn')],
  settled: '.reqtpl-tab .reqtpl-ended',
});
