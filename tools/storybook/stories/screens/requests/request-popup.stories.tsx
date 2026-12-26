import type { Meta } from '@storybook/react-vite';
import { App } from '../../../../../packages/client/app';
import { answerRequest, openRequestPopup, requestHost } from '../../../fixtures/screens-people';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Request popup',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

export const Populated = screenStory('request-popup/populated', {
  host: requestHost(),
  open: [openRequestPopup],
  settled: '.reqtpl-popup',
});

export const AnsweredElsewhere = screenStory('request-popup/answered-elsewhere', {
  host: requestHost('answered'),
  open: [openRequestPopup, answerRequest('answered')],
  settled: '.reqtpl-popup .reqtpl-ended',
});

export const Withdrawn = screenStory('request-popup/withdrawn', {
  host: requestHost('withdrawn'),
  open: [openRequestPopup, answerRequest('withdrawn')],
  settled: '.reqtpl-popup .reqtpl-ended',
});
